import { Bot } from '@/core/bot';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { platformFetch } from '@/lib/http/platform-fetch';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { splitText } from '@/lib/shared/split-text';
import type { BotEvent, MessageEvent } from '@/types';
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

type TelegramEntity = { type: string; offset: number; length: number; user?: { id: number } };
type TelegramRaw = {
  text?: string;
  caption?: string;
  entities?: TelegramEntity[];
  caption_entities?: TelegramEntity[];
  reply_to_message?: { from?: { id: number } };
  callback_query?: unknown;
};

const MAX_CAPTION = 1024;
/** 申请进群、被拉进群、被停用，Telegram 默认不全发，要写明 */
const ALLOWED_UPDATES = ['message', 'channel_post', 'callback_query', 'chat_join_request', 'my_chat_member'];
const usernames = new Map<string, string>();

/**
 * Telegram Bot 实现
 */
export class TelegramBot extends Bot {
  private accessToken: string;
  private apiBase: string;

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
    const chat = await this.callApi<{ photo?: { small_file_id: string } }>('getChat', { chat_id: peerId });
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
  private convertMessage(message: Message): { text: string; entities?: unknown[] } {
    let text = '';
    const entities: unknown[] = [];

    for (const segment of message) {
      if (segment.type === 'text') {
        text += segment.data.text;
      } else if (segment.type === 'at') {
        const mention = `@${segment.data.name || segment.data.userId}`;
        entities.push({
          type: 'mention',
          offset: text.length,
          length: mention.length,
        });
        text += mention;
      }
    }

    return { text, entities: entities.length > 0 ? entities : undefined };
  }

  /** 点文字按钮会收到一条内容就是这几个字的消息。字少的两个排一行 */
  private keyboard(buttons: ReplyButton[]) {
    if (!buttons.length) return undefined;
    const perRow = buttons.every((b) => b.text.length <= 10) ? 2 : 1;
    const keys = buttons.map(({ text, url }) => (url ? { text, url } : { text, callback_data: text }));
    return { inline_keyboard: Array.from({ length: Math.ceil(keys.length / perRow) }, (_, i) => keys.slice(i * perRow, (i + 1) * perRow)) };
  }

  /** 若首段为图片，抽出 `file_id` 或 URL 供 sendPhoto，其余段作为 caption */
  private extractLeadingPhoto(message: Message): { photo: string | null; rest: Message } {
    if (message.length === 0) return { photo: null, rest: message };
    const [first, ...rest] = message;
    if (first.type !== 'image') return { photo: null, rest: message };
    const d = first.data as { url?: string; file?: string };
    const photo = (d.file || d.url || '').trim();
    if (!photo) return { photo: null, rest: message };
    return { photo, rest };
  }

  // ==================== 消息发送 ====================

  async sendMessage(target: SendTarget, message: Message): Promise<SendResult> {
    try {
      const chatId = target.type === 'private' ? target.userId : target.groupId;
      if (!this.accessToken) {
        return { success: false, error: 'Telegram access token missing' };
      }
      if (!chatId) {
        return { success: false, error: 'chat_id not resolved' };
      }

      const keyboard = this.keyboard(extrasOf(message).buttons);
      const { photo, rest } = this.extractLeadingPhoto(message);
      const { text, entities } = this.convertMessage(photo ? rest : message);
      /** 图片下面的说明最多 1024 个字符，放不下时图片和文字分开发 */
      const separate = text.length > MAX_CAPTION;
      let unsentPhoto = '';
      if (photo) {
        console.debug('[Telegram] sendPhoto', { targetType: target.type, captionLen: text.length });
        try {
          const result = await this.callApi<{ message_id: number }>('sendPhoto', {
            chat_id: chatId,
            photo,
            ...(separate ? {} : { caption: text || undefined, caption_entities: entities?.length ? entities : undefined, reply_markup: keyboard }),
          });
          if (!separate) return { success: true, messageId: String(result.message_id) };
        } catch (error) {
          // 超时的可能已经发出去了，不能再发一遍
          if (!separate && error instanceof Error && error.name === 'TimeoutError') throw error;
          // Telegram 取不到图片时，文字和按钮照样要发到
          if (/^https?:/.test(photo)) unsentPhoto = photo;
          else if (!text) throw error;
        }
      }
      console.debug('[Telegram] sendMessage', { targetType: target.type, textLen: text.length });

      // Telegram 单条消息最多 4096 个字符；@ 的位置按整段文字计算，拆分后只保留在第一段里的
      let messageId = '';
      const parts = splitText([text, unsentPhoto].filter(Boolean).join('\n'), 4096);
      for (const [i, part] of parts.entries()) {
        const inPart = i === 0
          ? entities?.filter((e) => {
              const { offset, length } = e as { offset: number; length: number };
              return offset + length <= part.length;
            })
          : undefined;
        const result = await this.callApi<{ message_id: number }>('sendMessage', {
          chat_id: chatId,
          text: part,
          entities: inPart?.length ? inPart : undefined,
          reply_markup: i === parts.length - 1 ? keyboard : undefined,
        });
        messageId = String(result.message_id);
      }

      return { success: true, messageId };
    } catch (error) {
      console.error('[Telegram] sendMessage failed', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async isAddressed(event: BotEvent): Promise<boolean> {
    const raw = event.raw as TelegramRaw | undefined;
    if (event.subType !== 'group' || !raw || raw.callback_query) return true;
    // Token 冒号前面就是机器人自己的编号
    const selfId = this.accessToken.split(':')[0];
    if (String(raw.reply_to_message?.from?.id ?? '') === selfId) return true;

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

  /** 点过按钮后要应答一次，否则按钮会一直显示加载中 */
  async finishEvent(event: BotEvent): Promise<void> {
    const raw = event.raw as { callback_query?: { id?: string | number } } | undefined;
    const id = raw?.callback_query?.id;
    if (id == null) return;
    await this.callApi('answerCallbackQuery', { callback_query_id: String(id) }).catch(() => {});
  }

  // ==================== 接入 ====================

  /** 核对 Token，成功时返回机器人资料 */
  async getMe(): Promise<{ name: string; username?: string }> {
    const me = await this.callApi<{ first_name: string; username?: string }>('getMe');
    return { name: me.first_name, username: me.username };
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

  /** 申请进群的人还没和机器人说过话，处理申请之前可以用申请里带的地址找他 */
  async reply(event: BotEvent, message: Message): Promise<SendResult> {
    if (event.type !== 'request') return super.reply(event, message);
    const { user_chat_id } = (event.raw ?? {}) as { user_chat_id?: number };
    return this.sendMessage({ type: 'private', userId: String(user_chat_id ?? event.sender.userId) }, message);
  }

  // ==================== 其他操作 ====================

  async recallMessage(messageId: string, event?: BotEvent): Promise<boolean> {
    if (event?.type !== 'message' || !/^\d+$/.test(messageId)) return false;
    return this.succeeds('deleteMessage', { chat_id: event.groupId ?? event.sender.userId, message_id: Number(messageId) });
  }

  /** 图片、语音、文件都原样带上，看得到是谁发的 */
  async forward(target: SendTarget, event: MessageEvent): Promise<SendResult> {
    if (!/^\d+$/.test(event.messageId)) return super.forward(target, event);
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
