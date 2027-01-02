import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { Adapter, type AdapterFeature, type FormUISchema } from '@/core/adapter';
import { secretEquals } from '@/lib/webhook/verify-secret';
import type { BotConfig, BotEvent, Message, MessageEvent } from '@/types';
import { WechatClawBot } from './bot';
import { imageRef, type ClawItem, type ClawMessage } from './ilink';

export const CLAW_SIGNATURE = 'x-claw-signature';
/** 接收地址是公开的，只处理我们自己从微信取来、再转过去的消息 */
export function signClaw(botToken: string, body: string): string {
  return createHmac('sha256', botToken).update(`wechat-claw\n${body}`).digest('base64url');
}

const ITEM = { text: 1, image: 2, voice: 3, file: 4, video: 5 };

/** 语音带着微信转好的文字时，当成他说的话 */
const wordsIn = (item: ClawItem | undefined): string => (item?.type === ITEM.text ? item.text_item?.text : item?.type === ITEM.voice ? item.voice_item?.text : '') ?? '';

function segmentOf(item: ClawItem): Message[number] | null {
  const words = wordsIn(item);
  if (words) return { type: 'text', data: { text: words } };
  if (item.type === ITEM.image) {
    const claw = item.image_item && imageRef(item.image_item);
    return { type: 'image', data: claw ? { file: claw.query ?? claw.link, claw } : {} };
  }
  if (item.type === ITEM.voice) return { type: 'audio', data: {} };
  if (item.type === ITEM.file) return { type: 'file', data: { name: item.file_item?.file_name ?? '' } };
  if (item.type === ITEM.video) return { type: 'video', data: {} };
  return null;
}

function contentOf(items: ClawItem[]): Message {
  const quoted = items.find((x) => x.ref_msg)?.ref_msg;
  const said = quoted && (wordsIn(quoted.message_item) || quoted.title);
  return [...(said ? [{ type: 'reply' as const, data: { messageId: '', text: said } }] : []), ...items.map(segmentOf).filter((x) => x !== null)];
}

/** 个人微信里的 ClawBot。试用：只给管理员自己用，只和扫码的那个人说话 */
export class WechatClawAdapter extends Adapter {
  /** 等它处理完再回应：没处理成的会再送一次，见 claw-poll.ts */
  readonly ackWithinMs = 15_000;

  constructor() {
    super('wechat_claw', '个人微信（试用）', '在自己的微信里用的助手', '💬');
  }

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  /** 都是扫码得来的，没有要填的 */
  getBotConfigUISchema(): FormUISchema {
    return { fields: [] };
  }

  createBot(config: BotConfig): WechatClawBot {
    return new WechatClawBot(config);
  }

  async verifyWebhook(rawData: unknown, headers: Record<string, string>, config: Record<string, unknown>): Promise<boolean> {
    const token = String(config.botToken ?? '');
    return typeof rawData === 'string' && token !== '' && secretEquals(headers[CLAW_SIGNATURE], signClaw(token, rawData));
  }

  async parseEvent(botId: string, rawData: unknown): Promise<BotEvent | null> {
    const message = rawData as ClawMessage | null;
    const id = String(message?.message_id ?? message?.create_time_ms ?? '');
    const from = message?.from_user_id;
    if (!message || !id || !from) return null;
    const content = contentOf(message.item_list ?? []);
    if (!content.length) return null;
    const event: MessageEvent = {
      id,
      messageId: id,
      type: 'message',
      subType: 'private',
      platform: this.platform,
      botId,
      timestamp: message.create_time_ms || Date.now(),
      sender: { userId: from, role: 'normal' },
      content,
      rawContent: content.map((s) => (s.type === 'text' ? String(s.data.text) : '')).join(''),
      raw: null,
    };
    return event;
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'user'];
  }
}
