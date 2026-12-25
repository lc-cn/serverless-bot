import { pathForLog } from '@/lib/shared/log-privacy';
import { Bot } from '@/core/bot';
import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { getKvRedis } from '@/lib/data-layer';
import { platformFetch } from '@/lib/http/platform-fetch';
import { extrasOf } from '@/lib/bots/reply-extras';
import { splitText } from '@/lib/shared/split-text';
import type { BotEvent } from '@/types';
import {
  Message,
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
  private apiBase: string = 'https://api.sgroup.qq.com';
  private tokenEndpoint: string = 'https://bots.qq.com/app/getAppAccessToken';

  // Access Token 缓存
  private accessToken: string = '';
  private tokenExpiresAt: number = 0;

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

  private toContent(message: Message): string {
    let content = '';
    for (const segment of message) {
      if (segment.type === 'text') {
        content += segment.data.text;
      } else if (segment.type === 'at') {
        // QQ @格式
        content += `<@${segment.data.userId}>`;
      }
    }
    // QQ 的按钮要单独申请，先写成可以照着回复的几个词。没有登记的网址 QQ 会拒绝整条消息，不写
    const words = extrasOf(message).buttons.filter((b) => !b.url).map((b) => `「${b.text}」`);
    return [content, words.length ? `可以回复：${words.join('、')}` : ''].filter(Boolean).join('\n\n');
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
    const to = replyAddress(event);
    const peer = resolveChatMemoryPeer(event);
    if (!to || !peer) return;
    const key = lastMessageKey(this.id, peer.peerType === 'group', peer.peerId);
    // 重试的旧消息不能盖住后来的消息
    const last = await getKvRedis().get<ReplyAddress>(key);
    if (!last || last.at <= to.at) await getKvRedis().set(key, to, { ex: LAST_MESSAGE_SEC });
  }

  /** 单聊和群聊先把图片交给 QQ，换一个编号；频道直接带上网址 */
  private async imageBody(path: string, v2: boolean, url: string): Promise<Record<string, unknown>> {
    if (!v2) return { image: url };
    const { file_info } = await this.callApi<{ file_info: string }>('POST', path.replace(/\/messages$/, '/files'), { file_type: 1, url, srv_send_msg: false });
    return { msg_type: 7, media: { file_info } };
  }

  private async sendAsReply({ path, v2, id, eventId }: ReplyAddress, message: Message): Promise<SendResult> {
    const content = this.toContent(message);
    const { image } = extrasOf(message);
    if (!content && !image) return { success: false, error: '没有可发送的文字内容' };
    try {
      let picture: Record<string, unknown> | null = null;
      if (image) {
        picture = await this.imageBody(path, v2, image).catch((error) => {
          // 图片没传上去时，文字照样要发到
          if (!content) throw error;
          return null;
        });
      }
      let messageId: string | undefined;
      for (const [i, part] of splitContent(content).entries()) {
        const send = (extra: Record<string, unknown> | null) =>
          this.callApi<{ id?: string }>('POST', path, {
            ...(part ? { content: part } : {}),
            msg_id: id,
            event_id: eventId,
            // 同一条消息回复多次时序号不能重复
            ...(v2 ? { msg_type: 0, msg_seq: nextMsgSeq() } : {}),
            ...extra,
          });
        const result = await (i === 0 && picture
          ? send(picture).catch((error) => {
              // QQ 不收这张图片时只发文字；超时的可能已经发出去了，不再发
              if (!part || !/QQ API error: 4/.test(String(error))) throw error;
              return send(null);
            })
          : send(null));
        messageId = result?.id;
      }
      return { success: true, messageId };
    } catch (error) {
      return { success: false, error: String(error) };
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
      if (last) {
        const fresh = Date.now() - last.at < (last.v2 ? REPLY_MS : CHANNEL_REPLY_MS);
        return this.sendAsReply(fresh ? last : { ...last, id: undefined }, message);
      }

      const content = this.toContent(message);

      if (!content) {
        return { success: false, error: 'No text content' };
      }

      // 构造消息体
      const msgBody: Record<string, unknown> = {
        content,
        msg_type: 0, // 文本消息
      };

      // 如果有 msg_id（被动消息），则加上
      // 通过 groupId 传递额外信息：格式 "groupId:msgId:eventId"
      const parts = target.groupId?.split(':') || [];
      const actualGroupId = parts[0];
      const msgId = parts[1];
      const eventId = parts[2];
      
      if (msgId) {
        msgBody.msg_id = msgId;
        msgBody.msg_seq = nextMsgSeq();
      }
      if (eventId) {
        msgBody.event_id = eventId;
      }

      let result: any;

      if (target.type === 'private') {
        // 单聊：/v2/users/{openid}/messages
        result = await this.callApi<any>('POST', `/v2/users/${target.userId}/messages`, msgBody);
      } else if (target.type === 'group') {
        // 群聊：/v2/groups/{group_openid}/messages
        result = await this.callApi<any>('POST', `/v2/groups/${actualGroupId}/messages`, msgBody);
      } else if ((target as any).type === 'channel') {
        // 频道子频道：/channels/{channel_id}/messages
        result = await this.callApi<any>('POST', `/channels/${actualGroupId}/messages`, msgBody);
      } else {
        return { success: false, error: 'Invalid target type' };
      }

      return { success: true, messageId: result?.id };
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
    return this.succeeds('POST', `/v2/groups/${group}/approval_join_request/${member}`, {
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

  /** 冲着机器人来的：@ 它的消息，或者群里全部消息中 @ 了它的 */
  async isAddressed(event: BotEvent): Promise<boolean> {
    const { t, d } = (event.raw ?? {}) as { t?: string; d?: { mentions?: { is_you?: boolean }[] } };
    return t !== 'GROUP_MESSAGE_CREATE' || Boolean(d?.mentions?.some((m) => m.is_you));
  }

  private succeeds(method: string, path: string, body?: unknown): Promise<boolean> {
    return this.callApi(method, path, body).then(() => true, () => false);
  }

  isGreeting(event: BotEvent): boolean {
    return (event.raw as { t?: string } | undefined)?.t === 'FRIEND_ADD';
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
