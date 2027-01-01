import { randomUUID } from 'node:crypto';
import { Bot } from '@/core/bot';
import { callbackOf, extrasOf } from '@/lib/bots/reply-extras';
import { getKvRedis } from '@/lib/data-layer';
import { platformFetch } from '@/lib/http/platform-fetch';
import { pathForLog } from '@/lib/shared/log-privacy';
import { splitText } from '@/lib/shared/split-text';
import type { BotConfig, BotEvent, Group, GroupDetail, Message, SendResult, SendTarget, User, UserDetail } from '@/types';
import type { LineEvent } from './types';

const API = 'https://api.line.me/v2/bot';
const DATA_API = 'https://api-data.line.me/v2/bot';
const MAX_TEXT = 5000;
/** 一次请求最多带几条消息 */
const MAX_MESSAGES = 5;
/** 回复用的 token 要在收到消息后 1 分钟内用掉，留一点余地 */
const REPLY_MS = 50_000;
const NAME_SEC = 24 * 60 * 60;
const COUNT_SEC = 60 * 60;
/** 群里引用机器人说过的话也算找它，编号记这么久 */
const SENT_SEC = 3 * 24 * 60 * 60;
/** 对方看到“正在输入”的最长时间，消息发出后自动消失 */
const LOADING_SEC = 20;

type Profile = { displayName: string; pictureUrl?: string };
type Look = { name: string; avatar?: string };
type OutMessage = Record<string, unknown>;

export class LineApiError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`LINE API error: ${status} ${detail}`);
  }
}

/** 群的编号以 C 开头，多人聊天以 R 开头 */
const roomPath = (id: string) => (id.startsWith('R') ? `/room/${id}` : `/group/${id}`);

export class LineBot extends Bot {
  private accessToken: string;
  /** 用过的回复 token；只能用一次 */
  private used = new Set<string>();

  constructor(config: BotConfig) {
    super(config.id, 'line', config.name, config.config, config.ownerId);
    this.accessToken = String(config.config.accessToken ?? '').trim();
  }

  private async callApi<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    try {
      const response = await platformFetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      if (!response.ok) throw new LineApiError(response.status, text);
      return (text ? JSON.parse(text) : {}) as T;
    } catch (error) {
      console.error('[LINE] API call failed', { method, path: pathForLog(path), error });
      throw error;
    }
  }

  // ==================== 发送 ====================

  private toMessages(message: Message): OutMessage[] {
    let text = '';
    for (const segment of message) {
      if (segment.type === 'text') text += segment.data.text;
      else if (segment.type === 'at' && segment.data.name) text += `@${segment.data.name} `;
    }
    const { image, buttons } = extrasOf(message);
    const out: OutMessage[] = [];
    // LINE 只收 https 的图片
    if (image?.startsWith('https://')) out.push({ type: 'image', originalContentUrl: image, previewImageUrl: image });
    if (text.trim()) out.push(...splitText(text, MAX_TEXT).map((part) => ({ type: 'text', text: part })));
    if (buttons.length && out.length) {
      out.push({
        type: 'flex',
        altText: buttons.map((b) => b.text).join(' / '),
        contents: {
          type: 'bubble',
          body: {
            type: 'box',
            layout: 'vertical',
            spacing: 'sm',
            contents: buttons.map((b) => ({
              type: 'button',
              style: 'secondary',
              height: 'sm',
              adjustMode: 'shrink-to-fit',
              // 用 postback：在群里点按钮算是对机器人说的，和随口说的话分得开。网址里的中文要转码，否则整条都发不出去
              action: b.url ? { type: 'uri', label: b.text, uri: new URL(b.url).href } : { type: 'postback', label: b.text, data: callbackOf(b), displayText: b.text },
            })),
          },
        },
      });
    }
    return out;
  }

  private async rememberSent(to: string, ids: string[]): Promise<void> {
    if (to.startsWith('U')) return;
    const kv = getKvRedis();
    await Promise.all(ids.map((id) => kv.set(this.sentKey(id), 1, { ex: SENT_SEC }))).catch(() => undefined);
  }

  private sentKey(messageId: string): string {
    return `bots:line-sent:${this.id}:${messageId}`;
  }

  private async deliver(to: string, messages: OutMessage[], replyToken?: string): Promise<SendResult> {
    if (!messages.length) return { success: false, error: '没有可发送的内容' };
    let messageId: string | undefined;
    let token = replyToken;
    const post = async (batch: OutMessage[]) => {
      if (token) {
        const once = token;
        token = undefined;
        this.markUsed(once);
        try {
          return await this.callApi<{ sentMessages?: { id: string }[] }>('POST', '/message/reply', { replyToken: once, messages: batch });
        } catch (error) {
          // token 过期时改为主动发送；其他错误换个接口也一样
          if (!(error instanceof LineApiError && error.status === 400 && /reply token/i.test(error.message))) throw error;
        }
      }
      return this.callApi<{ sentMessages?: { id: string }[] }>('POST', '/message/push', { to, messages: batch }, { 'X-Line-Retry-Key': randomUUID() });
    };
    let done = 0;
    try {
      for (let i = 0; i < messages.length; i += MAX_MESSAGES) {
        const ids = ((await post(messages.slice(i, i + MAX_MESSAGES))).sentMessages ?? []).map((m) => m.id);
        messageId = ids.at(-1) ?? messageId;
        done = i + MAX_MESSAGES;
        await this.rememberSent(to, ids);
      }
      return { success: true, messageId };
    } catch (error) {
      // 一次最多发 5 条，前面几批已经发出去了
      const text = (some: OutMessage[]) => some.map((m) => m.text ?? '').filter(Boolean).join('\n');
      return { success: false, error: String(error), ...(done ? { partial: { sent: text(messages.slice(0, done)), unsent: text(messages.slice(done)) } } : {}) };
    }
  }

  private markUsed(token: string): void {
    this.used.add(token);
    if (this.used.size > 1000) this.used.delete(this.used.values().next().value!);
  }

  /** 第一次回复用收到的 token，不占每月的条数；再发的和来不及的算主动发送 */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    const raw = event.raw as LineEvent | undefined;
    const to = raw?.source?.groupId ?? raw?.source?.roomId ?? raw?.source?.userId;
    if (!raw || !to) return super.reply(event, message);
    const token = raw.replyToken;
    const usable = token && !this.used.has(token) && Date.now() - event.timestamp < REPLY_MS;
    return this.deliver(to, this.toMessages(message), usable ? token : undefined);
  }

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    const to = target.type === 'group' ? target.groupId : target.userId;
    if (!to) return { success: false, error: '没有填写接收人' };
    return this.deliver(to, this.toMessages(message));
  }

  /** 群里有多少人，不含机器人自己；查不到是 null。一小时查一次 */
  private async memberCount(groupId: string): Promise<number | null> {
    const key = `bots:line-count:${this.id}:${groupId}`;
    const kv = getKvRedis();
    const known = await kv.get<number>(key).catch(() => null);
    if (known !== null) return known;
    const { count } = await this.callApi<{ count?: number }>('GET', `${roomPath(groupId)}/members/count`).catch(() => ({ count: undefined }));
    if (typeof count !== 'number') return null;
    await kv.set(key, count, { ex: COUNT_SEC }).catch(() => undefined);
    return count;
  }

  /**
   * 往这些群主动发一次要用掉几条：LINE 按收到的人数算。有的群查不到时 unsure 是 true。
   * left 是这个月还剩几条，不限或查不到时是 null。
   * https://developers.line.biz/en/reference/messaging-api/#get-quota
   */
  async pushCost(groupIds: readonly string[]): Promise<{ cost: number; unsure: boolean; left: number | null }> {
    const [counts, quota, used] = await Promise.all([
      Promise.all(groupIds.map((id) => this.memberCount(id))),
      this.callApi<{ type?: string; value?: number }>('GET', '/message/quota').catch(() => null),
      this.callApi<{ totalUsage?: number }>('GET', '/message/quota/consumption').catch(() => null),
    ]);
    const limited = quota?.type === 'limited' && typeof quota.value === 'number' && typeof used?.totalUsage === 'number';
    return { cost: counts.reduce<number>((sum, n) => sum + (n ?? 0), 0), unsure: counts.includes(null), left: limited ? Math.max(0, quota.value! - used!.totalUsage!) : null };
  }

  // ==================== 收到的事件 ====================

  isGreeting(event: BotEvent): boolean {
    return event.type === 'notice' && (event.raw as LineEvent | undefined)?.type === 'follow';
  }

  async isAddressed(event: BotEvent): Promise<boolean> {
    const raw = event.raw as LineEvent | undefined;
    if (event.subType !== 'group' || !raw?.message) return true;
    if (raw.message.mention?.mentionees.some((m) => m.isSelf)) return true;
    const quoted = raw.message.quotedMessageId;
    return quoted ? Boolean(await getKvRedis().get(this.sentKey(quoted)).catch(() => null)) : false;
  }

  /** 事件里只有编号，名字和头像要另外查；一天查一次 */
  async completeEvent(event: BotEvent): Promise<void> {
    if (event.type === 'request') return;
    const { groupId } = event;
    const raw = event.raw as LineEvent | undefined;
    if (groupId && !event.groupName) event.groupName = (await this.look(groupId, () => this.groupLook(groupId)))?.name;
    // 退群和取消关注以后查不到了
    if (raw?.type === 'memberLeft' || raw?.type === 'unfollow') return;
    const members = raw?.joined?.members.map((m) => m.userId) ?? [event.sender.userId];
    const people = (await Promise.all(members.map((id) => (id ? this.look(`${groupId ?? ''}:${id}`, () => this.userLook(id, groupId)) : null)))).filter((x) => x !== null);
    if (!people.length) return;
    event.sender.nickname = people.map((p) => p.name).join('、');
    event.sender.avatar = people[0].avatar;
  }

  private async look(id: string, find: () => Promise<Look | null>): Promise<Look | null> {
    const key = `bots:line-look:${this.id}:${id}`;
    const kv = getKvRedis();
    const known = await kv.get<Look>(key).catch(() => null);
    if (known) return known;
    const found = await find();
    if (found) await kv.set(key, found, { ex: NAME_SEC }).catch(() => undefined);
    return found;
  }

  private async userLook(userId: string, groupId?: string): Promise<Look | null> {
    const path = groupId ? `${roomPath(groupId)}/member/${userId}` : `/profile/${userId}`;
    const profile = await this.callApi<Profile>('GET', path).catch(() => null);
    return profile && { name: profile.displayName, avatar: profile.pictureUrl };
  }

  /** 多人聊天没有名字 */
  private async groupLook(groupId: string): Promise<Look | null> {
    if (groupId.startsWith('R')) return null;
    const group = await this.callApi<{ groupName: string; pictureUrl?: string }>('GET', `/group/${groupId}/summary`).catch(() => null);
    return group && { name: group.groupName, avatar: group.pictureUrl };
  }

  /** AI 想的时候让对方看到“正在输入”。群里没有这个功能 */
  startTyping(event: BotEvent): () => void {
    if (event.type === 'message' && event.subType === 'private') {
      void this.callApi('POST', '/chat/loading/start', { chatId: event.sender.userId, loadingSeconds: LOADING_SEC }).catch(() => undefined);
    }
    // 发出回答时 LINE 会自己收起来
    return () => undefined;
  }

  async openImage(data: Record<string, unknown>, signal: AbortSignal): Promise<Response | null> {
    // 有网址的是别的系统替对方发的图
    if (data.url || !data.file) return null;
    return fetch(`${DATA_API}/message/${data.file}/content`, { headers: { Authorization: `Bearer ${this.accessToken}` }, signal });
  }

  // ==================== 查询 ====================

  async getUserList(): Promise<User[]> {
    return [];
  }

  async getUserDetail(userId: string, groupId?: string): Promise<UserDetail | null> {
    const look = await this.userLook(userId, groupId);
    return look && { id: userId, name: look.name, nickname: look.name, avatar: look.avatar, role: 'normal' };
  }

  async getGroupList(): Promise<Group[]> {
    return [];
  }

  async getGroupDetail(groupId: string): Promise<GroupDetail | null> {
    const look = await this.groupLook(groupId);
    return look && { id: groupId, name: look.name };
  }

  async handleFriendRequest(): Promise<boolean> {
    return false;
  }

  async handleGroupRequest(): Promise<boolean> {
    return false;
  }

  /** LINE 不让机器人撤回自己发的消息 */
  async recallMessage(): Promise<boolean> {
    return false;
  }

  /** 查不到时抛出错误，接入时用来核对 token */
  async getInfo(): Promise<{ userId: string; displayName: string }> {
    return this.callApi('GET', '/info');
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    const info = await this.getInfo().catch(() => null);
    return { userId: info?.userId ?? '', nickname: info?.displayName ?? '' };
  }

  /** 把接收地址填到 LINE 那边。“Use webhook”开关仍要自己打开 */
  async setWebhook(endpoint: string): Promise<void> {
    await this.callApi('PUT', '/channel/webhook/endpoint', { endpoint });
  }
}
