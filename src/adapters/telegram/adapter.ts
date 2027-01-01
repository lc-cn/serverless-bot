import { z } from 'zod';
import { Adapter, FormUISchema, AdapterFeature } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { clicked } from '@/lib/bots/reply-extras';
import { storage } from '@/lib/persistence';
import { allowAccountLookup } from '@/lib/security/rate-limit';
import { TelegramBot } from './bot';
import { noteConnections, peerIn, personalAccounts, type BusinessConnection, type PersonalAccount } from './personal-accounts';
import {
  BotConfig,
  BotEvent,
  MessageEvent,
  NoticeEvent,
  RequestEvent,
  Message,
  MessageSegment,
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
    if (update.message?.migrate_to_chat_id) {
      const { chat, date, migrate_to_chat_id } = update.message;
      return { ...this.ownNotice(botId, eventId, chat, date), ownStatus: { movedTo: String(migrate_to_chat_id) } };
    }
    if (update.message) {
      return this.parseMessageEvent(botId, eventId, update.message);
    }
    // 改过的消息不再回答，否则对方改个错字就会收到两次回复；群里的只查有没有改成违规的
    if (update.edited_message) {
      const event = update.edited_message.chat.type === 'private' ? null : this.parseMessageEvent(botId, eventId, update.edited_message);
      return event && { ...event, edited: true };
    }
    if (update.channel_post) {
      return this.parseMessageEvent(botId, eventId, update.channel_post);
    }
    if (update.callback_query) {
      const event = this.parseCallbackQueryAsMessage(botId, eventId, update.callback_query);
      const { message, from } = update.callback_query;
      return event && message?.business_connection_id ? this.fromCustomer(event, message, from) : event;
    }

    if (update.chat_join_request) return this.parseJoinRequest(botId, eventId, update.chat_join_request);
    if (update.my_chat_member) return this.parseOwnStatus(botId, eventId, update.my_chat_member);

    if (update.business_message) return this.parseBusinessMessage(botId, eventId, update.business_message);
    if (update.business_connection) {
      await noteConnections(botId, [update.business_connection]);
      return null;
    }

    // inline_query 等暂不映射为 BotEvent
    return null;
  }

  /** 这条消息来自谁的个人账号；主人没允许的返回 null */
  private async accountOf(botId: string, link: string): Promise<{ account: PersonalAccount; all: PersonalAccount[] } | null> {
    let all = await personalAccounts(botId);
    if (!all.some((a) => a.link === link)) {
      // 接上时的通知没收到，补查一次
      const config = (await allowAccountLookup(botId, link)) ? await storage.getBot(botId) : null;
      // 查不到就算了：让 Telegram 重发会把后面的消息都堵住
      const connection = config && (await new TelegramBot(config).getConnection(link).catch(() => null));
      if (!connection) return null;
      await noteConnections(botId, [connection]);
      all = await personalAccounts(botId);
    }
    const account = all.find((a) => a.link === link);
    return account?.allowed && account.connected ? { account, all } : null;
  }

  /** 客人在个人账号里说的话或点的按钮；不该由机器人回的返回 null */
  private async fromCustomer(event: MessageEvent, { chat, business_connection_id }: TelegramMessage, from?: TelegramUser): Promise<MessageEvent | null> {
    const { botId } = event;
    const found = await this.accountOf(botId, business_connection_id!);
    // 两个接了机器人的账号互相说话，机器人会自己和自己聊个没完
    if (!found || !from || from.id !== chat.id || found.all.some((a) => a.allowed && a.id === String(from.id))) return null;
    const peer = peerIn(chat.id, found.account.id);
    return { ...event, sender: { ...event.sender, userId: peer }, inPersonalAccount: { canReply: found.account.canReply } };
  }

  /** 机器人接到了个人账号：客人说的照常处理，账号的主人自己回的只记下来 */
  private async parseBusinessMessage(botId: string, eventId: string, message: TelegramMessage): Promise<BotEvent | null> {
    const { chat, from, business_connection_id: link } = message;
    // 机器人替主人发的、系统自动发的不算；Telegram 官方号会发登录验证码，绝不能读
    if (!link || !from || from.is_bot || message.sender_business_bot || message.is_from_offline || chat.id === TELEGRAM_OFFICIAL) return null;
    const event = this.parseMessageEvent(botId, eventId, message);
    if (!event) return null;
    if (from.id === chat.id) return this.fromCustomer(event, message, from);
    const found = await this.accountOf(botId, link);
    if (!found || found.account.id !== String(from.id)) return null;
    return {
      id: eventId,
      type: 'notice',
      subType: 'custom',
      platform: 'telegram',
      botId,
      timestamp: event.timestamp,
      sender: event.sender,
      ownerSaid: { userId: peerIn(chat.id, found.account.id), text: event.rawContent },
      raw: message,
    };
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

  /** 只用来更新我们记的群，不运行流程 */
  private ownNotice(botId: string, eventId: string, chat: TelegramChat, date: number): NoticeEvent {
    return {
      id: eventId,
      type: 'notice',
      subType: 'custom',
      platform: 'telegram',
      botId,
      timestamp: date * 1000,
      sender: { userId: '', role: 'normal' },
      groupId: String(chat.id),
      recordOnly: true,
      raw: { chat },
    };
  }

  /** 机器人自己被拉进群、移出群、改了权限，或者被对方停用 */
  private parseOwnStatus(botId: string, eventId: string, update: TelegramOwnStatus): NoticeEvent | null {
    const { chat, from, date } = update;
    const out = (status: string) => status === 'left' || status === 'kicked';
    const [before, now] = [out(update.old_chat_member.status), out(update.new_chat_member.status)];
    const inPrivate = chat.type === 'private';
    if (!inPrivate && (now || before === now)) {
      return now && before ? null : { ...this.ownNotice(botId, eventId, chat, date), ...(now ? { ownStatus: 'removed' } : { groupName: chat.title, ownStatus: 'changed' }) };
    }
    if (before === now || inPrivate !== now) return null;
    return {
      id: eventId,
      type: 'notice',
      subType: 'custom',
      platform: 'telegram',
      botId,
      timestamp: date * 1000,
      sender: { userId: String(from.id), nickname: from.first_name, role: 'normal' },
      ...(inPrivate ? {} : { groupId: String(chat.id), groupName: chat.title, ownStatus: 'added' as const }),
      operatorId: String(from.id),
      happening: inPrivate ? 'unfollow' : 'added',
      extra: { event_type: inPrivate ? 'bot_blocked' : 'bot_added' },
      raw: update,
    };
  }

  /**
   * 内联键盘按钮：映射为 message 事件，rawContent / 文本为 callback `data`，便于触发器按关键词匹配；带编号的按钮放进 tapped。
   * 无 `message` 上下文（纯 inline_message_id）时不生成事件。
   */
  private parseCallbackQueryAsMessage(
    botId: string,
    eventId: string,
    cq: TelegramCallbackQuery,
  ): MessageEvent | null {
    const msg = cq.message;
    if (!msg) return null;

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
      ...clicked(cq.data ?? ''),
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
      ...(joined ? { people: people.map((m) => ({ id: String(m.id), name: m.first_name })) } : {}),
      raw: message,
    };
  }

  private parseMessageEvent(botId: string, eventId: string, message: TelegramMessage): MessageEvent | null {
    const isGroup =
      message.chat.type === 'group' ||
      message.chat.type === 'supergroup' ||
      message.chat.type === 'channel';

    const content: Message = [];
    const rawTextParts: string[] = [];

    // 话题里没引用任何消息时，平台也会写成引用了“创建话题”那条
    const quoted = message.reply_to_message?.forum_topic_created ? undefined : message.reply_to_message;
    if (quoted) {
      const text = message.quote?.text || quoted.text || quoted.caption;
      content.push({ type: 'reply', data: { messageId: String(quoted.message_id), ...(text ? { text } : {}) } });
      if (quoted.photo?.length) content.push(imageOf(quoted.photo, true));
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
      content.push(imageOf(message.photo));
      if (!message.caption && !message.text) rawTextParts.push('[图片]');
    }

    // 动图多半是拿来表达心情的，和贴纸一样处理；平台同时会把它写成文件
    if (message.animation) {
      content.push({ type: 'face', data: { file_id: message.animation.file_id, kind: 'animation' } });
      if (!message.caption) rawTextParts.push('[贴纸动图]');
    } else if (message.document) {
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
        data: { file_id: message.voice.file_id, kind: 'voice', duration: message.voice.duration },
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

    const other = otherContent(message);
    if (other) {
      content.push(other.segment);
      rawTextParts.push(other.text);
    }
    // 置顶、改群名、建话题这类通知也是消息，里面没有人说话
    if (rawTextParts.length === 0) return null;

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
      ...(message.forward_origin ? { forwarded: { at: message.forward_origin.date * 1000 } } : {}),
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

/** “Telegram”官方号，发登录验证码和系统通知 */
const TELEGRAM_OFFICIAL = 777000;

function imageOf(photo: TelegramPhotoSize[], quoted = false): MessageSegment {
  return {
    type: 'image',
    data: {
      url: '',
      file: photo[photo.length - 1].file_id,
      // 给模型看的不用原图，1280 以内足够看清文字
      preview: photo.findLast((p) => Math.max(p.width, p.height) <= 1280)?.file_id,
      ...(quoted ? { quoted } : {}),
    },
  };
}

/** 位置、名片这些没有文字的消息，写成 AI 和主人都看得懂的话 */
function otherContent(message: TelegramMessage): { segment: MessageSegment; text: string } | null {
  const { venue, contact, poll, dice, checklist } = message;
  // 地点消息里同时带着位置
  const location = venue?.location ?? message.location;
  if (location) {
    const { latitude, longitude } = location;
    const name = [venue?.title, venue?.address].filter(Boolean).join('，');
    return {
      segment: { type: 'location', data: { latitude, longitude, title: venue?.title, address: venue?.address } },
      text: `[位置] ${name ? `${name} ` : ''}(${latitude}, ${longitude})`,
    };
  }
  if (contact) {
    const phone = /^\d/.test(contact.phone_number) ? `+${contact.phone_number}` : contact.phone_number;
    const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ');
    // 发来自己的名片，就是在说自己的电话
    const own = contact.user_id !== undefined && contact.user_id === message.from?.id;
    return { segment: { type: 'custom', data: { kind: 'contact', phone, name } }, text: own ? phone : `[名片] ${name} ${phone}` };
  }
  if (poll) {
    const options = poll.options.map((o) => o.text);
    return { segment: { type: 'custom', data: { kind: 'poll', question: poll.question, options } }, text: `[投票] ${poll.question}：${options.join(' / ')}` };
  }
  if (checklist) {
    const tasks = checklist.tasks.map((x) => x.text);
    return { segment: { type: 'custom', data: { kind: 'checklist', title: checklist.title, tasks } }, text: `[清单] ${checklist.title}：${tasks.join(' / ')}` };
  }
  if (dice) return { segment: { type: 'custom', data: { kind: 'dice', emoji: dice.emoji, value: dice.value } }, text: `[贴纸${dice.emoji} ${dice.value}]` };
  if (message.story) return { segment: { type: 'share', data: { kind: 'story' } }, text: '[链接:动态]' };
  return null;
}

// ==================== Telegram 类型定义 ====================

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  inline_query?: unknown;
  chat_join_request?: TelegramJoinRequest;
  my_chat_member?: TelegramOwnStatus;
  business_message?: TelegramMessage;
  business_connection?: BusinessConnection;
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
  animation?: { file_id: string };
  location?: TelegramLocation;
  venue?: { location: TelegramLocation; title: string; address: string };
  contact?: { phone_number: string; first_name: string; last_name?: string; user_id?: number };
  poll?: { question: string; options: { text: string }[] };
  checklist?: { title: string; tasks: { text: string }[] };
  dice?: { emoji: string; value: number };
  story?: unknown;
  reply_to_message?: TelegramMessage;
  /** 只引用了那条消息里的一段 */
  quote?: { text: string };
  forum_topic_created?: unknown;
  /** 发到了某个人的个人账号，不是直接发给机器人的 */
  business_connection_id?: string;
  /** 机器人替主人发出的消息 */
  sender_business_bot?: unknown;
  is_from_offline?: boolean;
  /** 是转发来的；date 是原来那条的时间 */
  forward_origin?: { date: number };
  /** 关联的频道发了新内容，自动转到群里 */
  is_automatic_forward?: boolean;
  /** 普通群升级成了超级群，编号换成这个 */
  migrate_to_chat_id?: number;
  new_chat_members?: TelegramUser[];
  left_chat_member?: TelegramUser;
}

interface TelegramLocation {
  latitude: number;
  longitude: number;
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
