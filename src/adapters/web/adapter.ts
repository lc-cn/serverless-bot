import { z } from 'zod';
import { Adapter, type AdapterFeature, type FormUISchema } from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { visitorImagePath } from '@/lib/webchat/images';
import { signBody } from '@/lib/webchat/visitor';
import { secretEquals } from '@/lib/webhook/verify-secret';
import type { BotConfig, BotEvent, MessageEvent } from '@/types';
import { WebBot } from './bot';

/** 窗口发来、经 /api/webchat 核对过的一条消息 */
export const WebInboundSchema = z.object({
  botId: z.string(),
  id: z.uuid(),
  visitorId: z.string(),
  text: z.string(),
  /** 发来的图片编号 */
  image: z.string().optional(),
  at: z.number(),
});
export type WebInbound = z.infer<typeof WebInboundSchema>;
export const WEB_SIGNATURE = 'x-webchat-signature';

/** 网页聊天：放在客户自己网站上的窗口，消息直接存在我们这里，不经过别的平台 */
export class WebAdapter extends Adapter {
  /** 窗口会自己来取回复，不用等 */
  readonly ackWithinMs = 0;

  constructor() {
    super('web', '网页聊天', '放在自己网站上的聊天窗口', '💬');
  }

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigUISchema(): FormUISchema {
    return { fields: [] };
  }

  getSetupGuide(): AdapterSetupGuideDefinition | null {
    return null;
  }

  createBot(config: BotConfig): WebBot {
    return new WebBot(config);
  }

  async verifyWebhook(rawData: unknown, headers: Record<string, string>): Promise<boolean> {
    if (typeof rawData !== 'string') return false;
    let botId: unknown;
    try {
      botId = JSON.parse(rawData)?.botId;
    } catch {
      return false;
    }
    return typeof botId === 'string' && secretEquals(headers[WEB_SIGNATURE], signBody(botId, rawData));
  }

  async parseEvent(botId: string, rawData: unknown): Promise<BotEvent | null> {
    const parsed = WebInboundSchema.safeParse(rawData);
    // 签名里带着机器人编号，不能拿去发给别的机器人
    if (!parsed.success || parsed.data.botId !== botId) return null;
    const { id, visitorId, text, image, at } = parsed.data;
    const event: MessageEvent = {
      id,
      messageId: id,
      type: 'message',
      subType: 'private',
      platform: 'web',
      botId,
      timestamp: at,
      sender: { userId: visitorId, role: 'normal' },
      content: [
        ...(image ? [{ type: 'image' as const, data: { url: visitorImagePath(botId, image), file: image } }] : []),
        ...(text ? [{ type: 'text' as const, data: { text } }] : []),
      ],
      rawContent: [image ? '[图片]' : '', text].filter(Boolean).join('\n'),
      raw: parsed.data,
    };
    return event;
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'user'];
  }
}
