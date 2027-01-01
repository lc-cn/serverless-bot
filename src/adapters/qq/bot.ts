import type { ChatMenu, MenuItem } from '@/lib/bots/chat-menu';
import { menuFromQQ, menuToQQ, PANEL_REMARK, panelOf, type QQMenuItem } from './menu';
import { pathForLog } from '@/lib/shared/log-privacy';
import { Bot } from '@/core/bot';
import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { getKvRedis } from '@/lib/data-layer';
import { platformFetch } from '@/lib/http/platform-fetch';
import { extrasOf } from '@/lib/bots/reply-extras';
import { splitText } from '@/lib/shared/split-text';
import type { ActionFailure, ActionResult, BotEvent, GroupAccess, MemberRole } from '@/types';
import { asMarkdown, keyboardOf } from './keyboard';
import { hearsTaps } from './session';
import { ProactivePace } from './proactive-pace';
import {
  Message,
  MessageSegment,
  SendResult,
  SendTarget,
  User,
  UserDetail,
  Group,
  GroupDetail,
  BotConfig,
} from '@/types';

interface QQMessageData {
  id?: string;
  author?: { user_openid?: string };
  group_openid?: string;
  user_openid?: string;
  guild_id?: string;
  channel_id?: string;
}

/** 回复一条消息要用的地址和消息编号 */
interface ReplyAddress {
  path: string;
  /** 单聊和群聊用新版接口，频道用旧版 */
  v2: boolean;
  id?: string;
  /** 回复的不是消息，是加好友、被拉进群这样的事 */
  eventId?: string;
  at: number;
}

// 平台只允许在这段时间内回复一条消息，过后算主动推送
const REPLY_MS = 60 * 60 * 1000;
const CHANNEL_REPLY_MS = 5 * 60 * 1000;
/** 平台最多允许禁言 30 天 */
const MAX_MUTE_SEC = 30 * 24 * 60 * 60;
const LAST_MESSAGE_SEC = 7 * 24 * 60 * 60;

export const lastMessageKey = (botId: string, group: boolean, peerId: string) =>
  `bots:qq-last-message:${botId}:${group ? 'group' : 'private'}:${peerId}`;

/** 单聊、群聊、频道和频道私信的发送地址各不相同；不能回复的事件返回 null */
function replyAddress(event: BotEvent): ReplyAddress | null {
  const { t, d } = (event.raw ?? {}) as { t?: string; d?: QQMessageData };
  const { id: eventId } = (event.raw ?? {}) as { id?: string };
  if (event.type === 'notice' && eventId) {
    const at = { eventId, at: event.timestamp, v2: true };
    if (t === 'FRIEND_ADD') return { ...at, path: `/v2/users/${event.sender.userId}/messages` };
    if (t === 'GROUP_ADD_ROBOT') return { ...at, path: `/v2/groups/${event.groupId}/messages` };
  }
  if (t === 'INTERACTION_CREATE' && event.type === 'message' && eventId) {
    const at = { eventId, at: event.timestamp };
    if (d?.group_openid) return { ...at, path: `/v2/groups/${d.group_openid}/messages`, v2: true };
    if (d?.user_openid) return { ...at, path: `/v2/users/${d.user_openid}/messages`, v2: true };
    return d?.channel_id ? { ...at, path: `/channels/${d.channel_id}/messages`, v2: false } : null;
  }
  if (event.type !== 'message' || !t || !d?.id) return null;
  const base = { id: d.id, at: event.timestamp };
  if (t === 'C2C_MESSAGE_CREATE') {
    return { ...base, path: `/v2/users/${d.author?.user_openid ?? event.sender.userId}/messages`, v2: true };
  }
  if (t.startsWith('GROUP_') && d.group_openid) {
    return { ...base, path: `/v2/groups/${d.group_openid}/messages`, v2: true };
  }
  if (t === 'DIRECT_MESSAGE_CREATE' && d.guild_id) {
    return { ...base, path: `/dms/${d.guild_id}/messages`, v2: false };
  }
  if ((t === 'AT_MESSAGE_CREATE' || t === 'MESSAGE_CREATE') && d.channel_id) {
    return { ...base, path: `/channels/${d.channel_id}/messages`, v2: false };
  }
  return null;
}

/** 对方很久没来过时按编号找地址：频道的编号全是数字，群的不是 */
function addressOf({ type, groupId, userId }: SendTarget): ReplyAddress | null {
  if (type === 'private') return userId ? { path: `/v2/users/${encodeURIComponent(userId)}/messages`, v2: true, at: 0 } : null;
  if (!groupId) return null;
  const channel = /^\d+$/.test(groupId);
  return { path: `/${channel ? 'channels' : 'v2/groups'}/${encodeURIComponent(groupId)}/messages`, v2: !channel, at: 0 };
}

/** 官方没有写单条长度上限，按较保守的长度拆分 */
const MAX_CONTENT = 2000;
/** 单聊里一条消息最多回复 4 次，留一次给其他回复 */
const MAX_PARTS = 3;

/** 太长时每段放长一些，段数不超过平台允许的回复次数 */
function splitContent(content: string): string[] {
  let max = MAX_CONTENT;
  let parts = splitText(content, max);
  while (parts.length > MAX_PARTS) parts = splitText(content, (max *= 2));
  return parts;
}

/** 原消息已经过期，或回复它的次数用完了 */
const REPLY_USED_UP = /QQ API error: 4\d\d [^]*\b(?:304103|40034005|40034024|40034025|40034026|40034128)\b/;
/** 发得太快、对方不收或不是好友，换一种写法也发不出去 */
const HOPELESS = /QQ API error: 429|\b(?:40034100|40054004|40054013)\b/;
/** QQ 不收这种写法，没有发出去；超时的可能已经发出去了，不能再发 */
const refused = (error: unknown) => /QQ API error: 4/.test(String(error)) && !HOPELESS.test(String(error));

/** 消息里的网址没登记过，QQ 不收 */
const URL_REFUSED = /\b40054010\b/;
const WEB_ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"'，。！？、；：（）【】《》「」]+/gi;
/** 只留域名，点换成全角的：看得懂去哪看，QQ 不会当成网址 */
const siteIn = (address: string) => {
  const url = (/^http/i.test(address) ? address : `https://${address}`).replace(/[,)\]}].*$/, '');
  return URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '').replace(/[^\p{L}\p{N}.-].*$/u, '').replaceAll('.', '．') : '';
};
/** 去掉消息里的网址，最后写上到哪个网站看；没有网址、或去掉后什么都不剩时返回 null。bare：连网站也不写 */
function withoutUrls(body: Record<string, unknown>, bare = false): Record<string, unknown> | null {
  const { markdown, content } = body as { markdown?: { content: string }; content?: string };
  const before = markdown?.content ?? content ?? '';
  const after = before.replace(WEB_ADDRESS, '').trim();
  if (!after || after === before.trim()) return null;
  const sites = bare ? [] : [...new Set((before.match(WEB_ADDRESS) ?? []).map(siteIn).filter(Boolean))].slice(0, 3);
  const text = `${after}${sites.length ? `\n（网址发不了，请到 ${sites.join('、')} 查看）` : ''}`;
  return { ...body, ...(markdown ? { markdown: { content: text } } : { content: text }) };
}

/** 管理群时 QQ 给的编号 */
function whyNot(error: unknown): ActionFailure {
  const text = String(error);
  if (/\b40064004\b/.test(text)) return 'too_late';
  if (/QQ API error: 429/.test(text)) return 'too_fast';
  if (/\b(?:40062003|40103011|40103012|11253)\b|QQ API error: 403/.test(text)) return 'no_permission';
  return 'failed';
}
/** 机器人已经不在这个群里 */
const NOT_IN_GROUP = /\b(?:40011028|40034101|40054003)\b/;

/** 发布菜单时常见的拒绝原因 */
const MENU_REFUSED: Record<string, string> = {
  40030008: 'QQ 不接受其中的网址',
  40030009: 'QQ 还在处理上一次的修改，请过一会儿再试',
  40030013: '项数或字数超过了 QQ 的上限',
  40030020: 'QQ 认为其中有不合适的内容，请换个说法',
  11253: 'QQ 还没有给这个机器人开放这项功能',
};
function menuError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = Object.keys(MENU_REFUSED).find((x) => new RegExp(`\\b${x}\\b`).test(text));
  return code ? `${MENU_REFUSED[code]}（${code}）` : text;
}

/** 上传文件时的类型编号 */
const FILE_TYPES: Partial<Record<MessageSegment['type'], number>> = { image: 1, video: 2, audio: 3, file: 4 };

function nextMsgSeq(): number {
  return Math.floor(Math.random() * 1_000_000) + 1;
}

/**
 * QQ 机器人 API v2
 * 文档: https://bot.q.qq.com/wiki/develop/api-v2/
 */
export class QQBot extends Bot {
  private appId: string;
  private appSecret: string;
  private apiBase: string = 'https://api.bot.qq.com';
  private tokenEndpoint: string = 'https://bots.qq.com/app/getAppAccessToken';

  // Access Token 缓存
  private accessToken: string = '';
  private tokenExpiresAt: number = 0;
  private pace = new ProactivePace();

  constructor(config: BotConfig) {
    super(config.id, 'qq', config.name, config.config, config.ownerId);
    this.appId = (config.config.appId as string) || '';
    this.appSecret = (config.config.appSecret as string) || '';
  }

  /**
   * 获取 Access Token（带缓存）
   */
  private async getAccessToken(): Promise<string> {
    // 提前 60 秒刷新
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60000) {
      return this.accessToken;
    }

    try {
      const response = await platformFetch(this.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: this.appId,
          clientSecret: this.appSecret,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to get access token: ${response.status} ${errorText}`);
      }

      const data = await response.json() as { access_token: string; expires_in: string | number };
      this.accessToken = data.access_token;
      this.tokenExpiresAt = Date.now() + (parseInt(String(data.expires_in)) * 1000);

      console.log('[QQBot] Access token refreshed, expires in:', data.expires_in, 's');
      return this.accessToken;
    } catch (error) {
      console.error('[QQBot] Failed to get access token:', error);
      throw error;
    }
  }

  /**
   * 调用 QQ OpenAPI
   */
  private async callApi<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${this.apiBase}${path}`;

    try {
      const response = await platformFetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `QQBot ${token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`QQ API error: ${response.status} ${errorText}`);
      }

      // 撤回这样的接口成功时没有内容
      const text = await response.text();
      return (text ? JSON.parse(text) : {}) as T;
    } catch (error) {
      console.error('[QQBot] API call failed', { method, path: pathForLog(path), error });
      throw error;
    }
  }

  /** markdown：@ 人的写法和普通文字不一样 */
  private toContent(message: Message, markdown = false): string {
    let content = '';
    for (const segment of message) {
      if (segment.type === 'text') {
        // 客人的名字或 AI 的回答里带着这个标签时，不能真的 @ 所有人
        const text = String(segment.data.text).replace(/<(?=\s*qqbot-at-everyone)|@(?=everyone\b)/gi, '$&\u200B');
        content += markdown ? asMarkdown(text) : text;
      } else if (segment.type === 'at') {
        content += markdown ? `<qqbot-at-user id="${segment.data.userId}" />` : `<@${segment.data.userId}>`;
      }
    }
    return content;
  }

  /**
   * 回复收到的消息。必须带上原消息的编号，否则会被当成主动推送而受限。
   */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    const to = replyAddress(event);
    return to ? this.sendAsReply(to, message) : super.reply(event, message);
  }

  /** 记下每个会话最近一条消息，之后在控制台人工回复时要用 */
  async noteIncoming(event: BotEvent): Promise<void> {
    await this.answerClick(event);
    const to = replyAddress(event);
    const peer = resolveChatMemoryPeer(event);
    if (!to || !peer) return;
    const key = lastMessageKey(this.id, peer.peerType === 'group', peer.peerId);
    // 重试的旧消息不能盖住后来的消息
    const last = await getKvRedis().get<ReplyAddress>(key);
    if (!last || last.at <= to.at) await getKvRedis().set(key, to, { ex: LAST_MESSAGE_SEC });
  }

  /** 单聊和群聊先把图片、视频、语音、文件交给 QQ，换一个编号；频道只能发图片，直接带上网址 */
  private async mediaBody(path: string, v2: boolean, { type, data }: MessageSegment): Promise<Record<string, unknown>> {
    if (!v2) {
      if (type !== 'image') throw new Error('QQ 频道只能发图片');
      return { image: data.url };
    }
    const { file_info } = await this.callApi<{ file_info: string }>('POST', path.replace(/\/messages$/, '/files'), {
      file_type: FILE_TYPES[type],
      url: data.url,
      srv_send_msg: false,
      ...(type === 'file' && data.file_name ? { file_name: data.file_name } : {}),
    });
    return { msg_type: 7, media: { file_info } };
  }

  /** 从好到差的几种发法：带全部按钮、去掉打开网页的按钮（网址可能没登记）、把按钮写成文字 */
  private waysToSend(path: string, v2: boolean, message: Message, last: string, taps: boolean): Record<string, unknown>[] {
    const { buttons } = extrasOf(message);
    const says = buttons.filter((b) => !b.url);
    const words = says.length ? `可以回复：${says.map((b) => `「${b.text}」`).join('、')}` : '';
    const plain = [last, words].filter(Boolean).join('\n\n');
    // 普通文字里 @ 不了人，要用 Markdown
    const mentions = v2 && !buttons.length && last === this.toContent(message) && message.some((x) => x.type === 'at');
    const ways = v2 ? [buttons, ...(says.length < buttons.length ? [says] : [])].filter((x) => x.length) : [];
    return [
      ...(mentions ? [{ msg_type: 2, markdown: { content: this.toContent(message, true) } }] : []),
      ...ways.map((list) => ({
        msg_type: 2,
        // 按钮上面一定要有内容
        markdown: { content: (last === this.toContent(message) ? this.toContent(message, true) : asMarkdown(last)) || '👇' },
        keyboard: keyboardOf(list, path.startsWith('/v2/groups/'), taps),
      })),
      ...(plain ? [{ content: plain, ...(v2 ? { msg_type: 0 } : {}) }] : []),
    ];
  }

  private async sendAsReply({ path, v2, id, eventId }: ReplyAddress, message: Message): Promise<SendResult> {
    const content = this.toContent(message);
    const { buttons } = extrasOf(message);
    const media = message.filter((x) => FILE_TYPES[x.type] && x.data.url && !x.data.quoted);
    if (!content && !media.length && !buttons.length) return { success: false, error: '没有可发送的文字内容' };

    let source: Record<string, unknown> = { msg_id: id, event_id: eventId };
    /** 已经发出去的文字；只发出去了图片或文件时是空的 */
    let done: string[] | undefined;
    const post = async (body: Record<string, unknown>): Promise<string | undefined> => {
      // 同一条消息回复多次时序号不能重复
      const submit = async (x: Record<string, unknown>) => {
        // 不是回复的算主动消息，次数少得多，超出的排队
        if (path.startsWith('/v2/groups/') && !source.msg_id && !source.event_id) await this.pace.turn(path);
        return this.callApi<{ id?: string }>('POST', path, { ...x, ...source, ...(v2 ? { msg_seq: nextMsgSeq() } : {}) });
      };
      const send = () =>
        submit(body).catch((error) => {
          const plain = URL_REFUSED.test(String(error)) ? withoutUrls(body) : null;
          if (!plain) throw error;
          // 换了写法还被当成网址时，连网站也不写
          return submit(plain).catch((e) => {
            if (!URL_REFUSED.test(String(e))) throw e;
            return submit(withoutUrls(body, true)!);
          });
        });
      const sent = await send().catch((error) => {
        if (!v2 || !(source.msg_id || source.event_id) || !REPLY_USED_UP.test(String(error))) throw error;
        // 不能再当回复发的，改成主动消息
        source = {};
        return send();
      });
      done ??= [];
      return sent?.id;
    };
    /** 换着发法试，直到有一种 QQ 肯收 */
    const firstAccepted = async (ways: Record<string, unknown>[]): Promise<string | undefined> => {
      for (const [i, way] of ways.entries()) {
        try {
          return await post(way);
        } catch (error) {
          if (!refused(error)) throw error;
          if (i < ways.length - 1) continue;
          // 最简单的写法也不收，多半是这条消息不能再回复了
          if (!source.msg_id && !source.event_id) throw error;
          source = {};
          return post(way);
        }
      }
    };

    try {
      const parts = splitContent(content);
      const last = parts.pop() ?? '';
      const taps = v2 && buttons.some((b) => b.data !== undefined) && (await hearsTaps(this.id));
      const ways = this.waysToSend(path, v2, message, last, taps);
      let messageId: string | undefined;
      // 只有一张图片和一段文字时合成一条，其他情况每个文件单独发
      const together = media.length === 1 && media[0].type === 'image' && !buttons.length && !parts.length;
      const lost: MessageSegment[] = [];
      for (const file of media) {
        // 文件没传上去或 QQ 不收时，文字照样要发到
        const body = await this.mediaBody(path, v2, file).catch((error) => {
          if (!ways.length) throw error;
          return null;
        });
        if (!body) {
          if (file.type !== 'image') lost.push(file);
          continue;
        }
        try {
          messageId = await post({ ...body, ...(together && last ? { content: last } : {}) });
          if (together) return { success: true, messageId };
        } catch (error) {
          if (!ways.length || (together && !refused(error))) throw error;
          if (file.type !== 'image' && refused(error)) lost.push(file);
        }
      }
      // 收的人要知道少了东西
      const note = lost.length ? `（有 ${lost.length} 个文件没能发过来）` : '';
      if (note) parts.push(note);
      for (const part of parts) {
        await post({ content: part, ...(v2 ? { msg_type: 0 } : {}) });
        if (part !== note) done?.push(part);
      }
      if (ways.length) messageId = await firstAccepted(ways);
      return { success: true, messageId };
    } catch (error) {
      return { success: false, error: String(error), ...(done ? { partial: { sent: done.join('\n'), unsent: splitContent(content).slice(done.length).join('\n') } } : {}) };
    }
  }

  /** 应答按钮点击，否则按钮会一直显示加载中。只能应答一次，也有时限，所以在运行流程之前做 */
  private async answerClick(event: BotEvent): Promise<void> {
    const { t, d } = (event.raw ?? {}) as { t?: string; d?: QQMessageData };
    if (t !== 'INTERACTION_CREATE' || !d?.id) return;
    await this.callApi('PUT', `/interactions/${d.id}`, { code: 0 }).catch(() => {});
  }

  /** 单聊里显示“对方正在输入”，最长 60 秒，回复发出后自动消失 */
  startTyping(event: BotEvent): () => void {
    const to = replyAddress(event);
    if (to?.id && to.path.startsWith('/v2/users/')) {
      void this.callApi('POST', to.path, { msg_type: 6, input_notify: { input_type: 1, input_second: 60 }, msg_id: to.id, msg_seq: nextMsgSeq() }).catch(() => {});
    }
    return () => {};
  }

  /** 单聊底部的菜单 */
  async readMenu(): Promise<ChatMenu> {
    try {
      const { menu } = await this.callApi<{ menu?: { items?: QQMenuItem[] } }>('GET', '/v2/menu');
      return { items: menuFromQQ(menu?.items ?? []), canEdit: true };
    } catch (e) {
      return { items: [], canEdit: false, error: menuError(e) };
    }
  }

  /** 发布单聊的菜单，再把同样的内容放进群里的指令面板 */
  async saveMenu(items: MenuItem[]): Promise<void> {
    try {
      await this.callApi('PUT', '/v2/menu', { menu: { items: menuToQQ(items) } });
    } catch (e) {
      throw new Error(menuError(e));
    }
    try {
      const panel = panelOf(items);
      const { records } = await this.callApi<{ records?: { panel_id: string; panel?: { remark?: string } }[] | null }>('GET', '/v2/panels?scope=group&limit=50');
      const ours = records?.find((x) => x.panel?.remark === PANEL_REMARK);
      if (!panel.items.length) {
        if (ours) await this.callApi('DELETE', `/v2/panels/${ours.panel_id}`);
      } else if (ours) await this.callApi('PUT', `/v2/panels/${ours.panel_id}`, { panel });
      else await this.callApi('POST', '/v2/panels', { scope: 'group', target_type: 'all', panel });
    } catch (e) {
      throw new Error(`单聊的菜单已经发布，群里的指令没有更新：${menuError(e)}`);
    }
  }

  /**
   * 发送消息
   * 支持：单聊、群聊、频道子频道
   */
  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    try {
      const peerId = target.type === 'group' ? target.groupId : target.userId;
      const last = peerId
        ? await getKvRedis()
            .get<ReplyAddress>(lastMessageKey(this.id, target.type === 'group', peerId))
            .catch(() => null)
        : null;
      const to = last ?? addressOf(target);
      if (!to) return { success: false, error: 'Invalid target' };
      const fresh = Date.now() - to.at < (to.v2 ? REPLY_MS : CHANNEL_REPLY_MS);
      return await this.sendAsReply(fresh ? to : { ...to, id: undefined, eventId: undefined }, message);
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async getUserList(groupId?: string): Promise<User[]> {
    // QQ API v2 暂无直接获取群成员列表的接口（群聊场景）
    // 频道场景可用 /guilds/{guild_id}/members
    if (!groupId) return [];

    try {
      // 尝试频道成员接口
      const members = await this.callApi<any>('GET', `/guilds/${groupId}/members?limit=100`);
      if (Array.isArray(members)) {
        return members.map((m: any) => ({
          id: m.user?.id || '',
          name: m.nick || m.user?.username || '',
          role: 'normal' as const,
        }));
      }
      return [];
    } catch {
      return [];
    }
  }

  /** 只查得到加了机器人好友、私聊过的人 */
  async getUserDetail(userId: string, groupId?: string): Promise<UserDetail | null> {
    if (groupId) return null;
    try {
      const user = await this.callApi<{ username?: string; avatar?: string }>('GET', `/v2/users/${encodeURIComponent(userId)}/info`);
      if (!user.username) return null;
      return { id: userId, name: user.username, nickname: user.username, avatar: user.avatar || undefined, role: 'normal' };
    } catch {
      return null;
    }
  }

  async getGroupList(): Promise<Group[]> {
    // 获取机器人加入的频道列表
    try {
      const guilds = await this.callApi<any[]>('GET', '/users/@me/guilds');
      return guilds.map((g) => ({ id: g.id, name: g.name }));
    } catch {
      return [];
    }
  }

  async getGroupDetail(groupId: string): Promise<GroupDetail | null> {
    try {
      const guild = await this.callApi<any>('GET', `/guilds/${groupId}`);
      return { id: guild.id, name: guild.name, description: guild.description };
    } catch {
      return null;
    }
  }

  async handleFriendRequest(flag: string, approve: boolean, remark?: string): Promise<boolean> {
    // QQ 机器人不支持好友请求处理
    return true;
  }

  /** flag 是“群编号:申请人编号:申请编号”。机器人要是群管理员 */
  async handleGroupRequest(flag: string, approve: boolean, reason?: string): Promise<boolean> {
    const [group, member, ...request] = flag.split(':');
    return this.succeeds('POST', `/v2/groups/${encodeURIComponent(group)}/approval_join_request/${encodeURIComponent(member)}`, {
      op: approve ? 'approve' : 'decline',
      join_request_id: request.join(':') || undefined,
      ...(!approve && reason ? { reject_reason: reason } : {}),
    });
  }

  /** 机器人是群管理员时能撤回两分钟内的消息 */
  async recallMessage(messageId: string, event?: BotEvent): Promise<boolean> {
    const to = event && replyAddress(event);
    return to ? this.succeeds('DELETE', `${to.path}/${encodeURIComponent(messageId)}`) : false;
  }

  async tryRecall(groupId: string, messageId: string): Promise<ActionResult> {
    // 已经有人撤回了也算办好
    return this.attempt('DELETE', `/v2/groups/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(messageId)}`, undefined, /\b(?:40064009|40064010)\b/);
  }

  /** 群成员发的消息；频道和点按钮不算 */
  isMemberSpeech(event: BotEvent): boolean {
    const { t, d } = (event.raw ?? {}) as { t?: string; d?: QQMessageData };
    return event.type === 'message' && (t === 'GROUP_MESSAGE_CREATE' || t === 'GROUP_AT_MESSAGE_CREATE') && Boolean(d?.group_openid);
  }

  async memberRole(event: BotEvent): Promise<MemberRole> {
    const role = this.isMemberSpeech(event) ? (event.raw as { d: { author?: { member_role?: string } } }).d.author?.member_role : undefined;
    return role === 'owner' || role === 'admin' ? role : role === 'member' ? 'normal' : 'unknown';
  }

  /** https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_bot_state.get.html */
  async checkAccess(communityId: string): Promise<GroupAccess> {
    type State = { member_role?: string; recv_msg_setting?: string; allow_proactive_msg?: boolean; admin_permissions?: { permission: string; group_authorized: boolean }[] };
    try {
      const state = await this.callApi<State>('GET', `/v2/groups/${encodeURIComponent(communityId)}/bot_state`);
      const admin = state.member_role === 'admin' || state.member_role === 'owner';
      const allowed = (name: string) => admin && Boolean(state.admin_permissions?.some((x) => x.permission === name && x.group_authorized));
      return {
        state: 'in',
        can: {
          ...(state.recv_msg_setting ? { hear: state.recv_msg_setting === 'all' } : {}),
          ...(state.allow_proactive_msg === undefined ? {} : { speak: state.allow_proactive_msg }),
          ...(state.member_role ? { mute: admin, approve: admin } : {}),
          // 没给出授权列表时不能说没有权限
          ...(state.admin_permissions || (state.member_role && !admin) ? { delete: allowed('recall_others_message'), remove: allowed('remove_member') } : {}),
        },
      };
    } catch (error) {
      // 没给这个机器人开放查询时，只能等真的做不成才知道
      return { state: NOT_IN_GROUP.test(String(error)) ? 'out' : 'unknown', can: {} };
    }
  }

  /** 冲着机器人来的：@ 它的消息，或者群里全部消息中 @ 了它的 */
  async isAddressed(event: BotEvent): Promise<boolean> {
    const { t, d } = (event.raw ?? {}) as { t?: string; d?: { mentions?: { is_you?: boolean }[] } };
    return t !== 'GROUP_MESSAGE_CREATE' || Boolean(d?.mentions?.some((m) => m.is_you));
  }

  /** 禁言一段时间，0 秒是解除。机器人要是群管理员，管不了群主和别的管理员 */
  async muteMember(groupId: string, userId: string, seconds: number): Promise<boolean> {
    return (await this.tryMute(groupId, userId, seconds)).ok;
  }

  async tryMute(groupId: string, userId: string, seconds: number): Promise<ActionResult> {
    if (!Number.isFinite(seconds)) return { ok: false, reason: 'failed' };
    const until = new Date(Date.now() + Math.min(seconds, MAX_MUTE_SEC) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    return this.attempt('POST', `/v2/groups/${encodeURIComponent(groupId)}/restrict_chat_setting`, {
      members: [{ op: seconds > 0 ? 'add' : 'del', member_openid: userId, mute_expire_at: seconds > 0 ? until : '' }],
    });
  }

  /** 移出群。群主要给机器人打开“移除群成员” */
  async removeMember(groupId: string, userId: string): Promise<boolean> {
    return (await this.tryRemove(groupId, userId)).ok;
  }

  async tryRemove(groupId: string, userId: string): Promise<ActionResult> {
    return this.attempt('POST', `/v2/groups/${encodeURIComponent(groupId)}/batch_remove_members`, { member_openids: [userId] });
  }

  /** done：QQ 这样说也算办成了 */
  private attempt(method: string, path: string, body?: unknown, done?: RegExp): Promise<ActionResult> {
    return this.callApi(method, path, body).then(
      () => ({ ok: true }),
      (error) => (done?.test(String(error)) ? { ok: true } : { ok: false, reason: whyNot(error) }),
    );
  }

  private succeeds(method: string, path: string, body?: unknown): Promise<boolean> {
    return this.callApi(method, path, body).then(() => true, () => false);
  }

  isGreeting(event: BotEvent): boolean {
    return (event.raw as { t?: string } | undefined)?.t === 'FRIEND_ADD';
  }

  /** 机器人在 QQ 上的名字，查不到时是空的 */
  async getName(): Promise<string> {
    return (await this.callApi<{ username?: string }>('GET', '/users/@me').catch(() => null))?.username ?? '';
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    try {
      const me = await this.callApi<any>('GET', '/users/@me');
      return { userId: me.id || this.appId, nickname: me.username || 'QQ Bot' };
    } catch {
      return { userId: this.appId, nickname: 'QQ Bot' };
    }
  }
}
