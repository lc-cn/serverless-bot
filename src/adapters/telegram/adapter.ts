import { z } from 'zod';
import { Adapter, FormUISchema, AdapterFeature } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { TelegramBot } from './bot';
import {
  BotConfig,
  BotEvent,
  MessageEvent,
  NoticeEvent,
  RequestEvent,
  Message,
  UserRole,
} from '@/types';
import { rejectMissingSecret, secretEquals } from '@/lib/webhook/verify-secret';

/**
 * Telegram 适配器
 */
export class TelegramAdapter extends Adapter {
  constructor() {
    super(
      'telegram',
      'Telegram',
      'Telegram Bot API 适配器',
      '📱'
    );
  }

  // ==================== Schema 定义 ====================

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({
      // Telegram 适配器级别配置（如有需要）
    });
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({
      accessToken: z.string().min(1, 'Access Token 不能为空'),
      secret: z.string().optional(),
    });
  }

  getAdapterConfigUISchema(): FormUISchema {
    return { fields: [] };
  }

  getSetupGuide(): AdapterSetupGuideDefinition | null {
    return {
      namespace: 'telegram',
      sectionTitleKey: 'getTokenTitle',
      steps: [
        { titleKey: 'step1Title', body: { kind: 'rich', messageKey: 'step1Body' } },
        { titleKey: 'step2Title', body: { kind: 'rich', messageKey: 'step2Body' } },
        { titleKey: 'step3Title', body: { kind: 'rich', messageKey: 'step3Body' } },
        { titleKey: 'step4Title', body: { kind: 'rich', messageKey: 'step4Body' } },
      ],
      tipKey: 'tip',
    };
  }

  getBotConfigUISchema(): FormUISchema {
    return {
      fields: [
        {
          name: 'accessToken',
          label: 'Bot Token',
          type: 'password',
          required: true,
          placeholder: '从 @BotFather 获取的 Token',
          description: '格式: 123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
        },
        {
          name: 'secret',
          label: '消息校验码（一般不用改）',
          type: 'password',
          required: false,
          placeholder: '可不填，系统会自动生成',
          description: '用来确认消息确实来自 Telegram。只能用字母、数字、下划线和短横线。',
        },
      ],
    };
  }

  // ==================== Bot 管理 ====================

  createBot(config: BotConfig): TelegramBot {
    return new TelegramBot(config);
  }

  // ==================== 事件处理 ====================

  async parseEvent(
    botId: string,
    rawData: unknown,
    headers: Record<string, string>
  ): Promise<BotEvent | null> {
    const update = rawData as TelegramUpdate;
    const eventId = `update:${update.update_id}`;

    if (update.message?.new_chat_members || update.message?.left_chat_member) {
      return this.parseMemberEvent(botId, eventId, update.message);
    }
    if (update.message) {
      return this.parseMessageEvent(botId, eventId, update.message);
    }
    // 改过的消息不再处理，否则对方改个错字就会收到两次回复
    if (update.channel_post) {
      return this.parseMessageEvent(botId, eventId, update.channel_post);
    }
    if (update.callback_query) {
      return this.parseCallbackQueryAsMessage(botId, eventId, update.callback_query);
    }

    if (update.chat_join_request) return this.parseJoinRequest(botId, eventId, update.chat_join_request);
    if (update.my_chat_member) return this.parseOwnStatus(botId, eventId, update.my_chat_member);

    // inline_query 等暂不映射为 BotEvent
    return null;
  }

  private parseJoinRequest(botId: string, eventId: string, request: TelegramJoinRequest): RequestEvent {
    const { chat, from, bio, date } = request;
    return {
      id: eventId,
      type: 'request',
      subType: 'group_join',
      platform: 'telegram',
      botId,
      timestamp: date * 1000,
      sender: { userId: String(from.id), nickname: from.first_name, role: 'normal' },
      groupId: String(chat.id),
      groupName: chat.title,
      comment: bio,
      flag: `${chat.id}:${from.id}`,
      raw: request,
    };
  }

  /** 机器人自己被拉进群，或者被对方停用；其他变化不管 */
  private parseOwnStatus(botId: string, eventId: string, update: TelegramOwnStatus): NoticeEvent | null {
    const { chat, from, date } = update;
    const out = (status: string) => status === 'left' || status === 'kicked';
    const [before, now] = [out(update.old_chat_member.status), out(update.new_chat_member.status)];
    const inPrivate = chat.type === 'private';
    if (before === now || inPrivate !== now) return null;
    return {
      id: eventId,
      type: 'notice',
      subType: 'custom',
      platform: 'telegram',
      botId,
      timestamp: date * 1000,
      sender: { userId: String(from.id), nickname: from.first_name, role: 'normal' },
      ...(inPrivate ? {} : { groupId: String(chat.id), groupName: chat.title }),
      operatorId: String(from.id),
      happening: inPrivate ? 'unfollow' : 'added',
      extra: { event_type: inPrivate ? 'bot_blocked' : 'bot_added' },
      raw: update,
    };
  }

  /**
   * 内联键盘按钮：映射为 message 事件，rawContent / 文本为 callback `data`，便于触发器按关键词匹配。
   * 无 `message` 上下文（纯 inline_message_id）时不生成事件。
   */
  private parseCallbackQueryAsMessage(
    botId: string,
    eventId: string,
    cq: TelegramCallbackQuery,
  ): MessageEvent | null {
    const msg = cq.message;
    if (!msg) return null;

    const data = cq.data ?? '';
    const isGroup =
      msg.chat.type === 'group' ||
      msg.chat.type === 'supergroup' ||
      msg.chat.type === 'channel';
    const role: UserRole = 'normal';

    return {
      id: eventId,
      type: 'message',
      subType: isGroup ? 'group' : 'private',
      platform: 'telegram',
      botId,
      timestamp: Date.now(),
      sender: {
        userId: String(cq.from?.id ?? msg.from?.id ?? 0),
        nickname: cq.from?.first_name || msg.from?.first_name || 'Unknown',
        role,
      },
      content: data ? [{ type: 'text', data: { text: data } }] : [],
      rawContent: data,
      groupId: isGroup ? String(msg.chat.id) : undefined,
      groupName: isGroup ? msg.chat.title : undefined,
      messageId: `cb:${String(cq.id)}`,
      raw: { callback_query: cq, message: msg },
    };
  }

  /** 有人进群或离开；几个人一起进群时名字放在一起，只当成一次 */
  private parseMemberEvent(botId: string, eventId: string, message: TelegramMessage): NoticeEvent | null {
    const joined = Boolean(message.new_chat_members);
    const members = message.new_chat_members ?? [message.left_chat_member!];
    const humans = members.filter((m) => !m.is_bot);
    if (humans.length === 0 && !joined) return null;
    const people = humans.length > 0 ? humans : members;
    return {
      id: eventId,
      type: 'notice',
      subType: joined ? 'group_member_increase' : 'group_member_decrease',
      happening: joined ? 'join' : 'leave',
      platform: 'telegram',
      botId,
      timestamp: message.date * 1000,
      sender: { userId: String(people[0].id), nickname: people.map((m) => m.first_name).join('、'), role: 'normal' },
      groupId: String(message.chat.id),
      groupName: message.chat.title,
      ...(humans.length === 0 ? { recordOnly: true } : {}),
      operatorId: message.from ? String(message.from.id) : undefined,
      targetId: String(people[0].id),
      raw: message,
    };
  }

  private parseMessageEvent(botId: string, eventId: string, message: TelegramMessage): MessageEvent {
    const isGroup =
      message.chat.type === 'group' ||
      message.chat.type === 'supergroup' ||
      message.chat.type === 'channel';

    const content: Message = [];
    const rawTextParts: string[] = [];

    if (message.reply_to_message?.message_id != null) {
      content.push({
        type: 'reply',
        data: { messageId: String(message.reply_to_message.message_id) },
      });
    }

    if (message.text) {
      content.push({ type: 'text', data: { text: message.text } });
      rawTextParts.push(message.text);
    }
    if (message.caption) {
      content.push({ type: 'text', data: { text: message.caption } });
      rawTextParts.push(message.caption);
    }

    if (message.photo?.length) {
      const largestPhoto = message.photo[message.photo.length - 1];
      content.push({
        type: 'image',
        data: {
          url: '',
          file: largestPhoto.file_id,
          // 给模型看的不用原图，1280 以内足够看清文字
          preview: message.photo.findLast((p) => Math.max(p.width, p.height) <= 1280)?.file_id,
        },
      });
      if (!message.caption && !message.text) rawTextParts.push('[图片]');
    }

    if (message.document) {
      content.push({
        type: 'file',
        data: {
          file_id: message.document.file_id,
          file_name: message.document.file_name,
          mime_type: message.document.mime_type,
        },
      });
      if (!message.text && !message.caption) {
        rawTextParts.push(`[文件:${message.document.file_name || message.document.file_id}]`);
      }
    }
    if (message.voice) {
      content.push({
        type: 'audio',
        data: { file_id: message.voice.file_id, duration: message.voice.duration },
      });
      if (!message.text && !message.caption) rawTextParts.push('[语音]');
    }
    if (message.audio) {
      content.push({
        type: 'audio',
        data: {
          file_id: message.audio.file_id,
          duration: message.audio.duration,
          title: message.audio.title,
          performer: message.audio.performer,
        },
      });
      if (!message.text && !message.caption) rawTextParts.push('[音频]');
    }
    if (message.video) {
      content.push({
        type: 'video',
        data: { file_id: message.video.file_id, duration: message.video.duration },
      });
      if (!message.text && !message.caption) rawTextParts.push('[视频]');
    }
    if (message.video_note) {
      content.push({
        type: 'video',
        data: {
          file_id: message.video_note.file_id,
          kind: 'video_note',
          duration: message.video_note.duration,
        },
      });
      if (!message.text && !message.caption) rawTextParts.push('[视频消息]');
    }
    if (message.sticker) {
      content.push({
        type: 'face',
        data: {
          file_id: message.sticker.file_id,
          emoji: message.sticker.emoji,
          set_name: message.sticker.set_name,
        },
      });
      if (!message.text && !message.caption) {
        rawTextParts.push(message.sticker.emoji ? `[贴纸${message.sticker.emoji}]` : '[贴纸]');
      }
    }

    // 匿名管理员以群的名义发言
    const role: UserRole = isGroup && message.sender_chat?.id === message.chat.id ? 'admin' : 'normal';
    const from = message.from ?? message.sender_chat;
    let displayName = 'Unknown';
    const fullName = from ? [from.first_name, from.last_name].filter(Boolean).join(' ') : '';
    if (from) {
      if ('first_name' in from && from.first_name) {
        displayName = from.first_name;
      } else if ('title' in from && from.title) {
        displayName = from.title;
      }
    }

    return {
      id: eventId,
      type: 'message',
      subType: isGroup ? 'group' : 'private',
      platform: 'telegram',
      botId,
      timestamp: message.date * 1000,
      sender: {
        userId: String(from?.id || 0),
        nickname: displayName,
        fullName: fullName || undefined,
        role,
      },
      content,
      rawContent: rawTextParts.join('\n').trim(),
      groupId: isGroup ? String(message.chat.id) : undefined,
      groupName: isGroup ? message.chat.title : undefined,
      messageId: String(message.message_id),
      ...(!isGroup && /^\/start(\s|$)/.test(message.text ?? '') ? { happening: 'follow' as const } : {}),
      raw: message,
    };
  }

  async verifyWebhook(
    rawData: unknown,
    headers: Record<string, string>,
    config: Record<string, unknown>,
    _query?: Record<string, string>
  ): Promise<boolean> {
    const secret = (config.secret as string | undefined)?.trim();
    if (!secret) return rejectMissingSecret('Telegram', 'Webhook Secret');
    return secretEquals(headers['x-telegram-bot-api-secret-token'], secret);
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'group', 'user', 'file'];
  }
}

// ==================== Telegram 类型定义 ====================

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  inline_query?: unknown;
  chat_join_request?: TelegramJoinRequest;
  my_chat_member?: TelegramOwnStatus;
}

/** 有人申请进群；user_chat_id 是申请人和机器人的私聊，处理之前能发消息 */
interface TelegramJoinRequest {
  chat: TelegramChat;
  from: TelegramUser;
  user_chat_id: number;
  date: number;
  bio?: string;
}

/** 机器人自己在一个会话里的身份变了 */
interface TelegramOwnStatus {
  chat: TelegramChat;
  from: TelegramUser;
  date: number;
  old_chat_member: { status: string };
  new_chat_member: { status: string };
}

interface TelegramCallbackQuery {
  id: string | number;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  /** 频道消息等场景下可能只有 sender_chat */
  sender_chat?: TelegramChat;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  voice?: TelegramVoice;
  audio?: TelegramAudio;
  video?: TelegramVideo;
  video_note?: TelegramVideoNote;
  sticker?: TelegramSticker;
  reply_to_message?: TelegramMessage;
  new_chat_members?: TelegramUser[];
  left_chat_member?: TelegramUser;
}

interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
}

interface TelegramVoice {
  file_id: string;
  duration: number;
}

interface TelegramAudio {
  file_id: string;
  duration: number;
  performer?: string;
  title?: string;
}

interface TelegramVideo {
  file_id: string;
  duration: number;
}

interface TelegramVideoNote {
  file_id: string;
  duration: number;
}

interface TelegramSticker {
  file_id: string;
  emoji?: string;
  set_name?: string;
}

interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}
