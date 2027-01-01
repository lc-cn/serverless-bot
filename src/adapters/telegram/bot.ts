import { Bot } from '@/core/bot';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';
import type { ChatMenu, MenuItem } from '@/lib/bots/chat-menu';
import { callbackOf, extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { entitiesOf, formatText, type TelegramEntity } from './format';
import { personalAccounts, splitPeer, type BusinessConnection } from './personal-accounts';
import { splitText } from '@/lib/shared/split-text';
import { messageText } from '@/lib/chat/message-text';
import type { ActionFailure, ActionResult, BotEvent, GroupAccess, MemberRole, MessageEvent } from '@/types';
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

type TelegramRaw = {
  text?: string;
  caption?: string;
  entities?: TelegramEntity[];
  caption_entities?: TelegramEntity[];
  message_id?: number;
  chat?: { id?: number; type?: string };
  /** 匿名管理员、频道以自己的名义发言时才有 */
  sender_chat?: { id: number };
  /** 关联的频道发了新内容，自动转到群里 */
  is_automatic_forward?: boolean;
  message_thread_id?: number;
  is_topic_message?: boolean;
  reply_to_message?: { from?: { id: number }; forum_topic_created?: unknown };
  callback_query?: { id?: string | number; message?: TelegramRaw };
  /** 客人是发给主人的个人账号的 */
  business_connection_id?: string;
};
/** 相册一次最多 10 张 */
const MAX_ALBUM = 10;
/** “正在输入”只显示 5 秒，要一直续；太久了多半是卡住了 */
const TYPING_EVERY_MS = 4_500;
const TYPING_MAX_MS = 2 * 60_000;

const MAX_CAPTION = 1024;
/** 申请进群、被拉进群、被停用、接到个人账号这些，Telegram 默认不全发，要写明 */
const ALLOWED_UPDATES = ['message', 'edited_message', 'channel_post', 'callback_query', 'chat_join_request', 'my_chat_member', 'business_message', 'business_connection'];
/** 管理员名单记这么久；没查到的只记几秒 */
const ADMINS_MS = 5 * 60_000;
const ADMINS_RETRY_MS = 5_000;
const MAX_ADMINS = 500;
type ChatMember = { status: string; user: { id: number }; can_send_messages?: boolean; can_delete_messages?: boolean; can_restrict_members?: boolean; can_invite_users?: boolean };

/** Telegram 只给一句英文说明，没有编号 */
function whyNot(error: unknown): ActionFailure {
  const text = String(error);
  if (/only for supergroups/i.test(text)) return 'needs_supergroup';
  if (/too many requests/i.test(text)) return 'too_fast';
  if (/administrator of the chat|chat owner|can't (restrict|remove) (self|chat)/i.test(text)) return 'is_admin';
  if (/message can't be deleted for everyone/i.test(text)) return 'too_late';
  if (/not enough rights|admin_required|message can't be deleted|need administrator|bot is not a member|kicked|forbidden/i.test(text)) return 'no_permission';
  return /user not found|participant_id_invalid|user_not_participant/i.test(text) ? 'gone' : 'failed';
}
type TelegramCommand = { command: string; description: string };
const MENU_COMMAND = /^menu\d+$/;
/** 不到 30 秒或超过 366 天，Telegram 都当成永久 */
const MIN_BAN_SEC = 60;
const MAX_BAN_SEC = 365 * 24 * 60 * 60;
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + Math.floor(seconds);
/** 解除禁言：全部放开，实际还是受群本身的设置限制 */
const ALL_PERMISSIONS = Object.fromEntries(
  ['send_messages', 'send_audios', 'send_documents', 'send_photos', 'send_videos', 'send_video_notes', 'send_voice_notes', 'send_polls', 'send_other_messages', 'add_web_page_previews', 'react_to_messages', 'change_info', 'invite_users', 'pin_messages', 'manage_topics'].map((x) => [`can_${x}`, true]),
);
const usernames = new Map<string, string>();

/** 客人是在主人的个人账号里说话的，回复也要从那里发 */
function businessOf(event: BotEvent): string | undefined {
  const raw = event.raw as TelegramRaw | undefined;
  return event.type === 'message' ? (raw?.callback_query?.message ?? raw)?.business_connection_id : undefined;
}

/** 这条消息在哪个话题里。普通的引用也带 message_thread_id，那个不能用来发消息 */
function threadOf(event: BotEvent): string | undefined {
  const raw = event.raw as TelegramRaw | undefined;
  const { is_topic_message, message_thread_id } = raw?.callback_query?.message ?? raw ?? {};
  return is_topic_message && message_thread_id ? String(message_thread_id) : undefined;
}

/**
 * Telegram Bot 实现
 */
export class TelegramBot extends Bot {
  private accessToken: string;
  private apiBase: string;
  /** 已经引用过的消息 */
  private quoted = new WeakSet<BotEvent>();

  constructor(config: BotConfig) {
    super(config.id, 'telegram', config.name, config.config, config.ownerId);
    this.accessToken = (config.config.accessToken as string) || '';
    this.apiBase = `https://api.telegram.org/bot${this.accessToken}`;
  }

  /**
   * 调用 Telegram API
   */
  private async callApi<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const url = `${this.apiBase}/${method}`;

    try {
      const response = await platformFetch(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: params ? JSON.stringify(params) : undefined,
        },
        outboundFetch,
      );

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`Telegram API non-JSON response (status ${response.status}): ${text.slice(0, 120)}...`);
      }

      if (!data.ok) {
        // 普通群升级成超级群后编号会变，用新的编号再发
        const movedTo = data.parameters?.migrate_to_chat_id;
        if (movedTo && params?.chat_id && String(params.chat_id) !== String(movedTo)) {
          return await this.callApi<T>(method, { ...params, chat_id: movedTo });
        }
        throw new Error(data.description || `Telegram API error (status ${response.status})`);
      }

      return data.result as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Telegram] callApi failed', { method, error: msg });
      throw err;
    }
  }

  async openImage(data: Record<string, unknown>, signal: AbortSignal): Promise<Response | null> {
    const fileId = data.preview ?? data.file;
    return fileId ? this.openFile(fileId, signal) : null;
  }

  async openAvatar(peerId: string, signal: AbortSignal): Promise<Response | null> {
    const chat = await this.callApi<{ photo?: { small_file_id: string } }>('getChat', { chat_id: splitPeer(peerId).chatId });
    return chat.photo ? this.openFile(chat.photo.small_file_id, signal) : null;
  }

  private async openFile(fileId: unknown, signal: AbortSignal): Promise<Response> {
    const { file_path } = await this.callApi<{ file_path?: string }>('getFile', { file_id: fileId });
    if (!file_path) throw new Error('Telegram 没有返回图片位置');
    // 地址里有机器人的密钥，不能写进错误或日志
    return outboundFetch(`https://api.telegram.org/file/bot${this.accessToken}/${file_path}`, { signal });
  }

  /**
   * 将统一消息格式转换为 Telegram 消息
   */
  private convertMessage(message: Message, links: boolean): { text: string; entities: TelegramEntity[] } {
    let text = '';
    const entities: TelegramEntity[] = [];

    for (const segment of message) {
      if (segment.type === 'text') {
        const part = formatText(String(segment.data.text ?? ''), { links });
        entities.push(...part.entities.map((e) => ({ ...e, offset: e.offset + text.length })));
        text += part.text;
      } else if (segment.type === 'at') {
        const id = Number(splitPeer(String(segment.data.userId)).chatId);
        const mention = `@${segment.data.name || segment.data.userId}`;
        // 没有用户名的人只能按编号提到
        if (id) entities.push({ type: 'text_mention', offset: text.length, length: mention.length, user: { id } });
        text += mention;
      }
    }

    return { text, entities };
  }

  /** 点文字按钮会收到一条内容就是这几个字的消息，带编号的只收到编号。字少的两个排一行 */
  private keyboard(buttons: ReplyButton[]) {
    if (!buttons.length) return undefined;
    const perRow = buttons.every((b) => b.text.length <= 10) ? 2 : 1;
    const keys = buttons.map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: callbackOf(b) }));
    return { inline_keyboard: Array.from({ length: Math.ceil(keys.length / perRow) }, (_, i) => keys.slice(i * perRow, (i + 1) * perRow)) };
  }

  /** 图片以外、要单独发一条的内容；认不出的返回 null */
  private attachment({ type, data }: Message[number]): { method: string; params: Record<string, unknown> } | null {
    if (data.quoted) return null;
    if (type === 'location' && data.latitude != null && data.longitude != null) {
      const { latitude, longitude, title, address } = data;
      return title && address ? { method: 'sendVenue', params: { latitude, longitude, title, address } } : { method: 'sendLocation', params: { latitude, longitude } };
    }
    if (type === 'custom' && data.kind === 'contact') return { method: 'sendContact', params: { phone_number: data.phone, first_name: data.name || data.phone } };
    const file = data.file_id || data.file || data.url;
    if (!file) return null;
    if (type === 'video') return data.kind === 'video_note' ? { method: 'sendVideoNote', params: { video_note: file } } : { method: 'sendVideo', params: { video: file } };
    if (type === 'audio') return data.kind === 'voice' ? { method: 'sendVoice', params: { voice: file } } : { method: 'sendAudio', params: { audio: file } };
    if (type === 'file') return { method: 'sendDocument', params: { document: file } };
    if (type === 'face') return data.kind === 'animation' ? { method: 'sendAnimation', params: { animation: file } } : { method: 'sendSticker', params: { sticker: file } };
    return null;
  }

  // ==================== 消息发送 ====================

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    /** 已经发出去的文字；只发出去了图片时是空的 */
    let sentText: string[] | undefined;
    let unsent = messageText(message);
    try {
      const { chatId, accountId } = target.type === 'private' ? splitPeer(target.userId ?? '') : { chatId: target.groupId };
      if (!this.accessToken) {
        return { success: false, error: 'Telegram access token missing' };
      }
      if (!chatId) {
        return { success: false, error: 'chat_id not resolved' };
      }

      const link = accountId ? await this.linkOf(accountId) : undefined;

      let messageId = '';
      let replyTo = target.replyTo ?? (message.find((s) => s.type === 'reply')?.data.messageId as string | undefined);
      const send = async (method: string, params: Record<string, unknown>) => {
        console.debug('[Telegram] send', { method, targetType: target.type });
        const result = await this.callApi<{ message_id: number } | { message_id: number }[]>(method, {
          business_connection_id: link,
          chat_id: chatId,
          message_thread_id: target.threadId ? Number(target.threadId) : undefined,
          // 引用的消息已经删掉时照样发出去；分成几条发时只引用一次
          reply_parameters: Number(replyTo) ? { message_id: Number(replyTo), allow_sending_without_reply: true } : undefined,
          ...params,
        });
        replyTo = undefined;
        messageId = String((Array.isArray(result) ? result[0] : result).message_id);
        sentText ??= [];
      };

      const keyboard = this.keyboard(extrasOf(message).buttons);
      const photos = message
        .filter((s) => s.type === 'image' && !s.data.quoted)
        .map((s) => String(s.data.file || s.data.url || '').trim())
        .filter(Boolean);
      const { text, entities } = this.convertMessage(message, Boolean(target.answering));

      for (const item of message.map((s) => this.attachment(s))) if (item) await send(item.method, item.params);

      /** 图片下面的说明最多 1024 个字符，放不下时图片和文字分开发；几张图时按钮只能放在文字上，也分开 */
      const separate = text.length > MAX_CAPTION || photos.length > 1;
      const unsentPhotos: string[] = [];
      for (let i = 0; i < photos.length; i += MAX_ALBUM) {
        const some = photos.slice(i, i + MAX_ALBUM);
        try {
          if (some.length > 1) {
            await send('sendMediaGroup', { media: some.map((media) => ({ type: 'photo', media })) });
            continue;
          }
          await send('sendPhoto', {
            photo: some[0],
            ...(separate ? {} : { caption: text || undefined, caption_entities: entities.length ? entities : undefined, reply_markup: keyboard }),
          });
          if (!separate) return { success: true, messageId };
        } catch (error) {
          // 超时的可能已经发出去了，不能再发一遍
          if (error instanceof Error && error.name === 'TimeoutError') {
            if (!separate || !text) throw error;
            continue;
          }
          // Telegram 取不到图片时，文字和按钮照样要发到
          const urls = some.filter((photo) => /^https?:/.test(photo));
          if (urls.length) unsentPhotos.push(...urls);
          else if (!text) throw error;
        }
      }

      // Telegram 单条消息最多 4096 个字符
      const whole = [text, ...unsentPhotos].filter(Boolean).join('\n');
      if (!whole.trim() && messageId) return { success: true, messageId };
      const parts = splitText(whole, 4096);
      let from = 0;
      for (const [i, part] of parts.entries()) {
        const start = whole.indexOf(part, from);
        from = start + part.length;
        const inPart = entitiesOf(entities, start, part.length);
        await send('sendMessage', {
          text: part,
          entities: inPart.length ? inPart : undefined,
          reply_markup: i === parts.length - 1 ? keyboard : undefined,
        });
        sentText?.push(part);
        unsent = whole.slice(from).trim();
      }

      return { success: true, messageId };
    } catch (error) {
      console.error('[Telegram] sendMessage failed', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...(sentText ? { partial: { sent: sentText.join('\n'), unsent } } : {}),
      };
    }
  }

  /** 回到对方说话的那个话题；群里第一条引用对方的话，人多时才看得出在回谁 */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    const raw = event.raw as TelegramRaw | undefined;
    const threadId = threadOf(event);
    if (event.type === 'message' && event.subType === 'private') {
      return this.sendMessage({ type: 'private', userId: event.sender.userId, threadId, answering: true }, message);
    }
    if (event.type === 'request') {
      // 申请进群的人还没和机器人说过话，处理申请之前可以用申请里带的地址找他
      const { user_chat_id } = (event.raw ?? {}) as { user_chat_id?: number };
      return this.sendMessage({ type: 'private', userId: String(user_chat_id ?? event.sender.userId), answering: true }, message);
    }
    if (!event.groupId) return super.reply(event, message);
    // 按钮是机器人自己发的，频道里是主人自己发的，都不引用
    const quotes = event.type === 'message' && raw && !raw.callback_query && raw.chat?.type !== 'channel' && !this.quoted.has(event);
    if (quotes) this.quoted.add(event);
    return this.sendMessage({ type: 'group', groupId: event.groupId, threadId, replyTo: quotes ? event.messageId : undefined, answering: true }, message);
  }

  startTyping(event: BotEvent): () => void {
    const chatId = event.type === 'message' ? event.groupId || splitPeer(event.sender.userId).chatId : undefined;
    if (!chatId || !this.accessToken) return () => undefined;
    const threadId = threadOf(event);
    const show = () =>
      void platformFetch(
        `${this.apiBase}/sendChatAction`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ business_connection_id: businessOf(event), chat_id: chatId, action: 'typing', message_thread_id: threadId ? Number(threadId) : undefined }),
        },
        outboundFetch,
        // 只是个提示，没显示出来不要紧
      ).then((r) => r.body?.cancel(), () => undefined);
    show();
    const started = Date.now();
    const timer = setInterval(() => (Date.now() - started > TYPING_MAX_MS ? clearInterval(timer) : show()), TYPING_EVERY_MS);
    return () => clearInterval(timer);
  }

  async isAddressed(event: BotEvent): Promise<boolean> {
    const raw = event.raw as TelegramRaw | undefined;
    if (event.subType !== 'group' || !raw || raw.callback_query) return true;
    // Token 冒号前面就是机器人自己的编号
    const selfId = this.accessToken.split(':')[0];
    if (!raw.reply_to_message?.forum_topic_created && String(raw.reply_to_message?.from?.id ?? '') === selfId) return true;

    const text = raw.text ?? raw.caption ?? '';
    for (const e of raw.entities ?? raw.caption_entities ?? []) {
      if (e.type === 'text_mention' && String(e.user?.id) === selfId) return true;
      if (e.type !== 'mention' && e.type !== 'bot_command') continue;
      const name = text.slice(e.offset, e.offset + e.length).split('@')[1];
      // 没写名字的命令（/help）是发给群里所有机器人的
      if (!name) return true;
      const own = await this.getUsername();
      // 查不到自己的名字时宁可多回一条，也不漏掉找它的人
      if (!own || name.toLowerCase() === own) return true;
    }
    return false;
  }

  private async getUsername(): Promise<string | null> {
    const cached = usernames.get(this.accessToken);
    if (cached) return cached;
    const name = (await this.getMe().catch(() => null))?.username?.toLowerCase() ?? null;
    if (name) usernames.set(this.accessToken, name);
    return name;
  }

  /** 客人在谁的个人账号里说话，就从那个账号发。查不到时不能改用机器人自己发，会发到别的聊天里 */
  private async linkOf(accountId: string): Promise<string> {
    const account = (await personalAccounts(this.id)).find((a) => a.id === accountId);
    if (!account?.allowed || !account.connected) throw new Error('this personal account is no longer connected to the bot');
    return account.link;
  }

  getConnection(id: string): Promise<BusinessConnection> {
    return this.callApi<BusinessConnection>('getBusinessConnection', { business_connection_id: id });
  }

  /** 点过按钮后要马上应答，否则按钮会一直显示加载中；等 AI 答完再应答就过期了 */
  async noteIncoming(event: BotEvent): Promise<void> {
    const id = (event.raw as TelegramRaw | undefined)?.callback_query?.id;
    if (id == null) return;
    await this.callApi('answerCallbackQuery', { callback_query_id: String(id) }).catch(() => {});
  }

  // ==================== 接入 ====================

  /** 核对 Token，成功时返回机器人资料 */
  async getMe(): Promise<{ name: string; username?: string; canConnect: boolean }> {
    const me = await this.callApi<{ first_name: string; username?: string; can_connect_to_business?: boolean }>('getMe');
    return { name: me.first_name, username: me.username, canConnect: Boolean(me.can_connect_to_business) };
  }

  async setWebhook(url: string, secret: string): Promise<void> {
    await this.callApi('setWebhook', {
      url,
      secret_token: secret,
      allowed_updates: ALLOWED_UPDATES,
    });
  }

  async getWebhook(): Promise<{ url: string; pending: number; complete: boolean; lastError?: string; lastErrorAt?: number }> {
    const info = await this.callApi<{
      url: string;
      pending_update_count?: number;
      allowed_updates?: string[];
      last_error_message?: string;
      last_error_date?: number;
    }>('getWebhookInfo');
    return {
      url: info.url,
      pending: info.pending_update_count ?? 0,
      complete: ALLOWED_UPDATES.every((x) => info.allowed_updates?.includes(x)),
      lastError: info.last_error_message,
      lastErrorAt: info.last_error_date ? info.last_error_date * 1000 : undefined,
    };
  }

  async deleteWebhook(): Promise<void> {
    await this.callApi('deleteWebhook');
  }

  // ==================== 用户相关 ====================

  async getUserList(groupId?: string): Promise<User[]> {
    if (!groupId) {
      // Telegram 不支持获取所有用户列表
      return [];
    }

    try {
      const result = await this.callApi<{ user: { id: number; first_name: string } }[]>(
        'getChatAdministrators',
        { chat_id: groupId }
      );

      return result.map((member) => ({
        id: String(member.user.id),
        name: member.user.first_name,
        role: 'admin' as const,
      }));
    } catch {
      return [];
    }
  }

  async getUserDetail(userId: string, groupId?: string): Promise<UserDetail | null> {
    try {
      if (groupId) {
        const result = await this.callApi<{
          user: { id: number; first_name: string; last_name?: string; username?: string };
          status: string;
        }>('getChatMember', { chat_id: groupId, user_id: userId });

        const role = ['creator', 'administrator'].includes(result.status)
          ? result.status === 'creator'
            ? 'owner'
            : 'admin'
          : 'normal';

        return {
          id: String(result.user.id),
          name: result.user.first_name,
          nickname: result.user.last_name
            ? `${result.user.first_name} ${result.user.last_name}`
            : result.user.first_name,
          role: role as 'normal' | 'admin' | 'owner',
          extra: { username: result.user.username },
        };
      } else {
        // 当没有 groupId 时，无法获取详细用户信息
        // Telegram API 限制：只能在群组中获取其他用户信息
        // 在私聊中，只能通过 Bot 接收到的信息了解用户
        return null;
      }
    } catch (error) {
      console.error('[Telegram] getUserDetail error:', error);
      return null;
    }
  }

  // ==================== 群组相关 ====================

  async getGroupList(): Promise<Group[]> {
    // Telegram 不支持获取群组列表
    return [];
  }

  async getGroupDetail(groupId: string): Promise<GroupDetail | null> {
    try {
      const result = await this.callApi<{
        id: number;
        title: string;
        description?: string;
        photo?: { small_file_id: string };
      }>('getChat', { chat_id: groupId });

      const memberCount = await this.callApi<number>('getChatMemberCount', {
        chat_id: groupId,
      });

      return {
        id: String(result.id),
        name: result.title,
        description: result.description,
        memberCount,
      };
    } catch {
      return null;
    }
  }

  // ==================== 请求处理 ====================

  async handleFriendRequest(
    flag: string,
    approve: boolean,
    remark?: string
  ): Promise<boolean> {
    // Telegram 不需要手动处理好友请求
    return true;
  }

  /** flag 是“群编号:申请人编号”；Telegram 不能写拒绝的理由 */
  async handleGroupRequest(flag: string, approve: boolean, _reason?: string): Promise<boolean> {
    const [chat_id, user_id] = flag.split(':');
    return this.succeeds(approve ? 'approveChatJoinRequest' : 'declineChatJoinRequest', { chat_id, user_id: Number(user_id) });
  }

  // ==================== 其他操作 ====================

  async tryRecall(groupId: string, messageId: string): Promise<ActionResult> {
    if (!/^\d+$/.test(messageId)) return { ok: false, reason: 'unsupported' };
    // 已经有人删掉了也算删好了
    return this.attempt('deleteMessage', { chat_id: groupId, message_id: Number(messageId) }, /message to delete not found/i);
  }

  async recallMessage(messageId: string, event?: BotEvent): Promise<boolean> {
    if (event?.type !== 'message' || !/^\d+$/.test(messageId)) return false;
    const link = businessOf(event);
    if (link) return this.succeeds('deleteBusinessMessages', { business_connection_id: link, message_ids: [Number(messageId)] });
    return this.succeeds('deleteMessage', { chat_id: event.groupId ?? event.sender.userId, message_id: Number(messageId) });
  }

  /** 禁言一段时间，0 秒是解除。机器人要是超级群的管理员并有“封禁用户”的权限，管不了群主和别的管理员 */
  async muteMember(groupId: string, userId: string, seconds: number): Promise<boolean> {
    return (await this.tryMute(groupId, userId, seconds)).ok;
  }

  async tryMute(groupId: string, userId: string, seconds: number): Promise<ActionResult> {
    // 变量没取到值时是空的，不能当成 0 去解除
    const time = String(seconds).trim() ? Number(seconds) : Number.NaN;
    if (!Number.isFinite(time) || time < 0) return { ok: false, reason: 'failed' };
    return this.attempt('restrictChatMember', {
      chat_id: groupId,
      user_id: Number(userId),
      permissions: time ? { can_send_messages: false } : ALL_PERMISSIONS,
      until_date: time ? inSeconds(Math.min(Math.max(time, MIN_BAN_SEC), MAX_BAN_SEC)) : undefined,
    });
  }

  /** 移出群。Telegram 只有封禁，封一分钟自动解除，以后还能再进来 */
  async removeMember(groupId: string, userId: string): Promise<boolean> {
    return (await this.tryRemove(groupId, userId)).ok;
  }

  async tryRemove(groupId: string, userId: string): Promise<ActionResult> {
    return this.attempt('banChatMember', { chat_id: groupId, user_id: Number(userId), until_date: inSeconds(MIN_BAN_SEC) });
  }

  /** done：平台这样说也算办成了 */
  private attempt(method: string, params: Record<string, unknown>, done?: RegExp): Promise<ActionResult> {
    return this.callApi(method, params).then(
      () => ({ ok: true }),
      (error) => (done?.test(String(error)) ? { ok: true } : { ok: false, reason: whyNot(error) }),
    );
  }

  /** 点按钮、频道里发的、频道自动转来的、以别的频道名义说的都不算 */
  isMemberSpeech(event: BotEvent): boolean {
    const raw = event.raw as TelegramRaw | undefined;
    if (event.type !== 'message' || event.subType !== 'group' || !raw || raw.callback_query) return false;
    return raw.chat?.type !== 'channel' && !raw.is_automatic_forward && (!raw.sender_chat || raw.sender_chat.id === raw.chat?.id);
  }

  private admins = new Map<string, { until: number; found: Promise<Map<string, MemberRole> | null> }>();

  private adminsOf(groupId: string): Promise<Map<string, MemberRole> | null> {
    const known = this.admins.get(groupId);
    if (known && Date.now() < known.until) return known.found;
    const found = this.callApi<ChatMember[]>('getChatAdministrators', { chat_id: groupId }).then(
      (list) => new Map(list.map((m): [string, MemberRole] => [String(m.user.id), m.status === 'creator' ? 'owner' : 'admin'])),
      () => null,
    );
    const entry = { until: Date.now() + ADMINS_MS, found };
    void found.then((x) => x || (entry.until = Date.now() + ADMINS_RETRY_MS));
    this.admins.delete(groupId);
    this.admins.set(groupId, entry);
    if (this.admins.size > MAX_ADMINS) this.admins.delete(this.admins.keys().next().value!);
    return found;
  }

  async memberRole(event: BotEvent): Promise<MemberRole> {
    if (!this.isMemberSpeech(event) || event.type !== 'message' || !event.groupId) return 'unknown';
    // 匿名管理员以群的名义发言
    if ((event.raw as TelegramRaw).sender_chat) return 'admin';
    const admins = await this.adminsOf(event.groupId);
    return admins ? (admins.get(event.sender.userId) ?? 'normal') : 'unknown';
  }

  async checkAccess(communityId: string): Promise<GroupAccess> {
    try {
      const [chat, me] = await Promise.all([
        this.callApi<{ type: string }>('getChat', { chat_id: communityId }),
        this.callApi<ChatMember>('getChatMember', { chat_id: communityId, user_id: Number(this.accessToken.split(':')[0]) }),
      ]);
      this.admins.delete(communityId);
      if (me.status === 'left' || me.status === 'kicked') return { state: 'out', can: {} };
      const admin = me.status === 'administrator';
      const needsSupergroup = chat.type !== 'supergroup';
      return {
        state: 'in',
        can: {
          // 不是管理员时，要在 BotFather 里关掉隐私模式才收得到全部消息
          hear: admin || (await this.callApi<{ can_read_all_group_messages?: boolean }>('getMe').then((x) => Boolean(x.can_read_all_group_messages), () => undefined)),
          speak: me.status !== 'restricted' || Boolean(me.can_send_messages),
          delete: admin && Boolean(me.can_delete_messages),
          mute: admin && Boolean(me.can_restrict_members) && !needsSupergroup,
          remove: admin && Boolean(me.can_restrict_members),
          approve: admin && Boolean(me.can_invite_users),
        },
        ...(needsSupergroup ? { needsSupergroup } : {}),
      };
    } catch (error) {
      return { state: /forbidden|kicked|chat not found|not a member/i.test(String(error)) ? 'out' : 'unknown', can: {} };
    }
  }

  // ==================== 聊天菜单 ====================

  /** 菜单就是命令列表。命令只能用英文，所以叫 /menu1，后面显示这一项的名字。别处加的命令不列出来，发布时原样留着 */
  async readMenu(): Promise<ChatMenu> {
    try {
      const items = (await this.commands()).filter((x) => MENU_COMMAND.test(x.command)).map((x): MenuItem => ({ name: x.description, do: 'say', text: '' }));
      return { items, canEdit: true };
    } catch (e) {
      return { items: [], canEdit: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async saveMenu(items: MenuItem[]): Promise<void> {
    const live = await this.commands();
    // 名字没变的沿用原来的编号：对方手里的旧菜单点了还是同一项
    const known = new Map(live.filter((x) => MENU_COMMAND.test(x.command)).map((x) => [x.description, x.command]));
    const used = new Set(known.values());
    const nextCommand = () => {
      let n = 1;
      while (used.has(`menu${n}`)) n++;
      used.add(`menu${n}`);
      return `menu${n}`;
    };
    const ours = items.map(({ name }) => {
      const description = name.trim();
      const command = known.get(description) ?? nextCommand();
      known.delete(description);
      return { command, description };
    });
    await this.callApi('setMyCommands', { commands: [...ours, ...live.filter((x) => !MENU_COMMAND.test(x.command))] });
  }

  private commands(): Promise<TelegramCommand[]> {
    return this.callApi<TelegramCommand[]>('getMyCommands');
  }

  /** 点了菜单收到的是 /menu1，换成这一项的名字，后面就和对方自己说的一样 */
  async completeEvent(event: BotEvent): Promise<void> {
    if (event.type !== 'message' || event.inPersonalAccount) return;
    const [, command, of] = /^\/(menu\d+)(?:@(\w+))?$/.exec(event.rawContent) ?? [];
    // 群里可能是点了别的机器人的菜单
    if (!command || (of && of.toLowerCase() !== (await this.getUsername()))) return;
    const name = (await this.commands()).find((x) => x.command === command)?.description;
    if (!name) return;
    event.rawContent = name;
    event.content = event.content.map((seg) => (seg.type === 'text' ? { type: 'text', data: { text: name } } : seg));
  }

  /** 图片、语音、文件都原样带上，看得到是谁发的 */
  async forward(target: SendTarget, event: MessageEvent): Promise<SendResult> {
    // 个人账号里的消息，机器人没有权限原样转发
    if (!/^\d+$/.test(event.messageId) || businessOf(event) || splitPeer(target.userId ?? '').accountId) return super.forward(target, event);
    try {
      const { message_id } = await this.callApi<{ message_id: number }>('forwardMessage', {
        chat_id: target.type === 'group' ? target.groupId : target.userId,
        from_chat_id: event.groupId ?? event.sender.userId,
        message_id: Number(event.messageId),
      });
      return { success: true, messageId: String(message_id) };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private succeeds(method: string, params: Record<string, unknown>): Promise<boolean> {
    return this.callApi<boolean>(method, params).then(Boolean, () => false);
  }

  async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
    try {
      const result = await this.callApi<{
        id: number;
        first_name: string;
        username?: string;
      }>('getMe');

      return {
        userId: String(result.id),
        nickname: result.first_name,
      };
    } catch {
      return { userId: '', nickname: '' };
    }
  }
}
