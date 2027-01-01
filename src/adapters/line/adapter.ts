import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { Adapter, type AdapterFeature, type FormUISchema } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { clicked } from '@/lib/bots/reply-extras';
import { rejectMissingSecret, secretEquals } from '@/lib/webhook/verify-secret';
import type { BotConfig, BotEvent, Message, MessageEvent, NoticeEvent } from '@/types';
import { LineBot } from './bot';
import type { LineEvent, LineMessage } from './types';

/**
 * LINE 官方账号适配器
 * 文档: https://developers.line.biz/en/docs/messaging-api/
 */
export class LineAdapter extends Adapter {
  /** LINE 建议尽快响应，免得后面的消息跟着等；留一点时间，马上就出错的还能让它重发 */
  readonly ackWithinMs = 1000;

  constructor() {
    super('line', 'LINE', 'LINE Messaging API 适配器', '🟢');
  }

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({ channelSecret: z.string().min(1), accessToken: z.string().min(1) });
  }

  getBotConfigUISchema(): FormUISchema {
    return {
      fields: [
        { name: 'channelSecret', label: 'Channel secret', type: 'password', required: true },
        { name: 'accessToken', label: 'Channel access token', type: 'password', required: true },
      ],
    };
  }

  getSetupGuide(): AdapterSetupGuideDefinition | null {
    return {
      namespace: 'line',
      sectionTitleKey: 'setupTitle',
      steps: [
        { titleKey: 'step1Title', body: { kind: 'rich', messageKey: 'step1Body' } },
        { titleKey: 'step2Title', body: { kind: 'rich', messageKey: 'step2Body' } },
        { titleKey: 'step3Title', body: { kind: 'rich', messageKey: 'step3Body' } },
        { titleKey: 'step4Title', body: { kind: 'rich', messageKey: 'step4Body' } },
      ],
      tipKey: 'tip',
      warns: [{ titleKey: 'warnTitle', listKeys: ['warnReply', 'warnPush'] }],
    };
  }

  createBot(config: BotConfig): LineBot {
    return new LineBot(config);
  }

  async verifyWebhook(rawData: unknown, headers: Record<string, string>, config: Record<string, unknown>): Promise<boolean> {
    const secret = String(config.channelSecret ?? '').trim();
    if (!secret) return rejectMissingSecret('LINE', 'Channel secret');
    if (typeof rawData !== 'string') return false;
    return secretEquals(headers['x-line-signature'], createHmac('sha256', secret).update(rawData, 'utf8').digest('base64'));
  }

  /** 一次推送里可能有好几个事件；检查地址时一个都没有 */
  splitWebhook(rawData: unknown): unknown[] {
    const events = (rawData as { events?: unknown } | null)?.events;
    return Array.isArray(events) ? events : [];
  }

  async parseEvent(botId: string, rawData: unknown): Promise<BotEvent | null> {
    const event = rawData as LineEvent;
    // standby 表示这个会话现在由别的系统负责，不能回复
    if (!event?.source || !event.webhookEventId || event.mode === 'standby') return null;
    const { source } = event;
    const groupId = source.groupId ?? source.roomId;
    const base = {
      id: event.webhookEventId,
      platform: 'line',
      botId,
      timestamp: event.timestamp,
      sender: { userId: source.userId ?? '', role: 'normal' as const },
      groupId,
      raw: event,
    };
    const said = (content: Message, rawContent: string, messageId: string): MessageEvent => ({
      ...base,
      type: 'message',
      subType: groupId ? 'group' : 'private',
      content,
      rawContent,
      messageId,
    });
    const notice = (subType: NoticeEvent['subType'], more: Partial<NoticeEvent> = {}): NoticeEvent => ({
      ...base,
      type: 'notice',
      subType,
      extra: { event_type: event.type, matchContent: `line:${event.type}` },
      ...more,
    });

    switch (event.type) {
      case 'message': {
        const parsed = event.message && parseMessage(event.message);
        return parsed ? said(parsed.content, parsed.rawContent, event.message!.id) : null;
      }
      // 底部菜单里的按钮和文字按钮，和对方说了这句话一样处理
      case 'postback': {
        const data = event.postback?.data ?? '';
        return data ? { ...said([], '', event.webhookEventId), ...clicked(data) } : null;
      }
      case 'follow':
      case 'unfollow':
        return notice('custom', { happening: event.type });
      case 'join':
        return notice('custom', { happening: 'added' });
      case 'memberJoined':
      case 'memberLeft': {
        const joined = event.type === 'memberJoined';
        const userId = (joined ? event.joined : event.left)?.members[0]?.userId ?? '';
        return notice(joined ? 'group_member_increase' : 'group_member_decrease', {
          happening: joined ? 'join' : 'leave',
          sender: { userId, role: 'normal' },
          targetId: userId || undefined,
        });
      }
      default:
        return null;
    }
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'group', 'user', 'notice', 'file'];
  }
}

function parseMessage(message: LineMessage): { content: Message; rawContent: string } | null {
  const media = { file_id: message.id, url: message.contentProvider?.originalContentUrl };
  switch (message.type) {
    case 'text': {
      const text = withoutSelf(message);
      return { content: [{ type: 'text', data: { text } }], rawContent: text };
    }
    case 'image':
      return { content: [{ type: 'image', data: { url: media.url ?? '', file: message.id } }], rawContent: '[图片]' };
    case 'video':
      return { content: [{ type: 'video', data: media }], rawContent: '[视频]' };
    case 'audio':
      return { content: [{ type: 'audio', data: media }], rawContent: '[语音]' };
    case 'file':
      return { content: [{ type: 'file', data: { ...media, file_name: message.fileName } }], rawContent: `[文件:${message.fileName ?? ''}]` };
    case 'location': {
      const label = [message.title, message.address].filter(Boolean).join(' ');
      return {
        content: [{ type: 'location', data: { label, x: message.latitude, y: message.longitude } }],
        rawContent: label || `[位置 ${message.latitude},${message.longitude}]`,
      };
    }
    case 'sticker': {
      const meaning = message.text || message.keywords?.[0];
      return {
        content: [{ type: 'face', data: { package_id: message.packageId, sticker_id: message.stickerId } }],
        rawContent: meaning ? `[贴图:${meaning}]` : '[贴图]',
      };
    }
    default:
      return null;
  }
}

/** 去掉 @ 机器人自己的那一段，剩下的才是对方说的话 */
function withoutSelf({ text = '', mention }: LineMessage): string {
  const own = (mention?.mentionees ?? []).filter((m) => m.isSelf).sort((a, b) => b.index - a.index);
  const rest = own.reduce((s, m) => s.slice(0, m.index) + s.slice(m.index + m.length), text).trim();
  return rest || text;
}
