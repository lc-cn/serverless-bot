import { z } from 'zod';
import {
  Adapter,
  FormUISchema,
  AdapterFeature,
  type WebhookGetResult,
  type WebhookResponse,
} from '@/core/adapter';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import { WECHAT_MP_HINTS, WechatMpBot } from './bot';
import type { BotConfig, BotEvent, Message, MessageEvent, NoticeEvent } from '@/types';
import { generateId } from '@/lib/shared/utils';
import { contentEventId } from '@/lib/webhook/event-id';
import { wechatMpVerifySignature } from './xml';
import { saidByMenu } from './menu';
import { wechatMpDecrypt, wechatMpVerifyMsgSignature } from './crypto';
import { processWechatMpWebhook } from './inbound';
import { buildWechatMpEncryptedPassiveXml, buildWechatMpPassiveCardXml, buildWechatMpPassiveImageXml, buildWechatMpPassiveTextXml } from './passive-reply';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';

const HAPPENINGS: Record<string, NoticeEvent['happening']> = { subscribe: 'follow', unsubscribe: 'unfollow', CLICK: 'menu' };

export class WechatMpAdapter extends Adapter {
  /** 微信 5 秒收不到响应会重发，并提示用户「服务故障」 */
  readonly ackWithinMs = 4500;

  constructor() {
    super(
      'wechat_mp',
      '微信公众号',
      '微信公众平台：收发文本消息，支持明文、兼容和安全模式',
      '💬',
    );
  }

  getAdapterConfigSchema(): z.ZodSchema {
    return z.object({});
  }

  getBotConfigSchema(): z.ZodSchema {
    return z.object({
      appId: z.string().min(1, 'AppID 不能为空'),
      appSecret: z.string().min(1, 'AppSecret 不能为空'),
      token: z.string().min(1, '服务器配置 Token 不能为空'),
      encodingAESKey: z
        .string()
        .optional()
        .refine(
          (s) => s == null || s === '' || s.trim().length === 43,
          'EncodingAESKey 须为公众平台生成的 43 位，或留空（仅明文模式）',
        ),
    });
  }

  getBotConfigUISchema(): FormUISchema {
    return {
      fields: [
        {
          name: 'appId',
          label: 'AppID',
          type: 'text',
          required: true,
          placeholder: '开发者 ID (AppID)',
          description: '公众平台 开发 → 基本配置 中的 AppID。',
        },
        {
          name: 'appSecret',
          label: 'AppSecret',
          type: 'password',
          required: true,
          placeholder: 'AppSecret',
          description: '用于获取 access_token，请勿泄露。',
        },
        {
          name: 'token',
          label: '服务器配置 Token',
          type: 'password',
          required: true,
          placeholder: '与公众平台「服务器配置」一致',
          description: '用于 URL 校验；明文为 signature，安全/兼容模式为 msg_signature 组签名之一。',
        },
        {
          name: 'encodingAESKey',
          label: 'EncodingAESKey（可选）',
          type: 'password',
          required: false,
          placeholder: '43 位，与公众平台「消息加解密」一致；留空=仅明文',
          description:
            '启用安全模式或兼容模式时必填；平台随机生成 43 位。留空时按明文解析与验签。',
        },
      ],
    };
  }

  getSetupGuide(): AdapterSetupGuideDefinition | null {
    return {
      namespace: 'wechat_mp',
      sectionTitleKey: 'setupTitle',
      steps: [
        { titleKey: 'step1Title', body: { kind: 'rich', messageKey: 'step1Body' } },
        { titleKey: 'step2Title', body: { kind: 'rich', messageKey: 'step2Body' } },
        { titleKey: 'step3Title', body: { kind: 'plain', messageKey: 'step3Body' } },
        { titleKey: 'step4Title', body: { kind: 'plain', messageKey: 'step4Body' } },
      ],
      tipKey: 'tip',
    };
  }

  createBot(config: BotConfig): WechatMpBot {
    return new WechatMpBot(config);
  }

  handleWebhookGet(query: Record<string, string>, botConfig: Record<string, unknown>): WebhookGetResult | null {
    const echostr = query.echostr;
    const signature = query.signature;
    const timestamp = query.timestamp;
    const nonce = query.nonce;
    const token = String(botConfig.token || '').trim();
    const appId = String(botConfig.appId || '').trim();
    const aesKey = String(botConfig.encodingAESKey || '').trim();

    if (echostr == null || timestamp == null || nonce == null) {
      return null;
    }

    const msgSig = (query.msg_signature || '').trim();
    if (msgSig) {
      if (!aesKey || !appId) {
        return { type: 'plain', body: 'forbidden', status: 403 };
      }
      if (!wechatMpVerifyMsgSignature(token, timestamp, nonce, echostr, msgSig)) {
        return { type: 'plain', body: 'forbidden', status: 403 };
      }
      try {
        const plain = wechatMpDecrypt(echostr, aesKey, appId);
        return { type: 'plain', body: plain };
      } catch {
        return { type: 'plain', body: 'forbidden', status: 403 };
      }
    }

    if (signature == null) {
      return null;
    }
    if (!wechatMpVerifySignature(token, timestamp, nonce, signature)) {
      return { type: 'plain', body: 'forbidden', status: 403 };
    }
    return { type: 'plain', body: echostr };
  }

  async parseEvent(botId: string, rawData: unknown, _headers: Record<string, string>): Promise<BotEvent | null> {
    const fields = rawData as Record<string, string>;
    if (!fields || typeof fields !== 'object') return null;

    const msgType = fields.MsgType;
    const from = fields.FromUserName;
    const createTime = Number(fields.CreateTime) || Math.floor(Date.now() / 1000);

    if (!from) return null;

    if (msgType === 'event') {
      const evName = fields.Event;
      if (!evName) return null;
      // 微信建议事件用 FromUserName + CreateTime 排重；加上事件名、EventKey 和模板消息回执的 MsgID，避免同一秒的不同事件互相覆盖
      const id = fields.CreateTime
        ? `event:${from}:${fields.CreateTime}:${evName}:${fields.EventKey ?? ''}:${fields.MsgID ?? ''}`
        : generateId();
      const said = evName === 'CLICK' ? saidByMenu(fields.EventKey) : null;
      if (said) {
        return {
          id,
          type: 'message',
          subType: 'private',
          platform: 'wechat_mp',
          botId,
          timestamp: createTime * 1000,
          sender: { userId: from, nickname: undefined, role: 'normal' },
          content: [{ type: 'text', data: { text: said } }],
          rawContent: said,
          messageId: id,
          raw: fields,
        } satisfies MessageEvent;
      }
      const scene = evName === 'SCAN' || evName === 'subscribe' ? fields.EventKey?.replace(/^qrscene_/, '') : undefined;
      return {
        id,
        type: 'notice',
        subType: 'custom',
        happening: HAPPENINGS[evName],
        platform: 'wechat_mp',
        botId,
        timestamp: createTime * 1000,
        sender: { userId: from, role: 'normal' },
        extra: {
          event_type: evName,
          matchContent: `wechat_mp:${evName}`,
          event_key: fields.EventKey,
          ticket: fields.Ticket,
          // 带参数二维码里的参数，用来分清是从哪里来的
          ...(scene ? { scene } : {}),
          // 用菜单扫码的结果
          ...(fields.ScanResult ? { scan_result: fields.ScanResult } : {}),
        },
        // 开着位置上报时隔几秒就来一次，不是对方在说话
        ...(evName === 'LOCATION' ? { recordOnly: true } : {}),
        raw: fields,
      } satisfies NoticeEvent;
    }

    if (msgType === 'text') {
      const content = fields.Content || '';
      const msgId = fields.MsgId;
      if (!msgId) return null;
      return {
        id: `message:${msgId}`,
        type: 'message',
        subType: 'private',
        platform: 'wechat_mp',
        botId,
        timestamp: createTime * 1000,
        sender: { userId: from, nickname: undefined, role: 'normal' },
        content: content ? [{ type: 'text', data: { text: content } }] : [],
        rawContent: content,
        messageId: msgId,
        raw: fields,
      } satisfies MessageEvent;
    }

    const msgId = fields.MsgId || `${createTime}:${msgType}`;
    const parts: Message = [];
    let rawContent = '';

    if (msgType === 'image') {
      const url = fields.PicUrl?.trim();
      if (url) parts.push({ type: 'image', data: { url } });
      rawContent = fields.Content?.trim() || '[图片]';
    } else if (msgType === 'voice') {
      const mediaId = fields.MediaId;
      if (mediaId) parts.push({ type: 'audio', data: { media_id: mediaId, format: fields.Format } });
      // 公众号开了语音识别时，微信会附上转好的文字；末尾的句号去掉，才能和按钮、关键词对上
      rawContent = fields.Recognition?.replace(/[。.]$/, '').trim() || '[语音]';
    } else if (msgType === 'video' || msgType === 'shortvideo') {
      const mediaId = fields.MediaId;
      if (mediaId) parts.push({ type: 'video', data: { media_id: mediaId, thumb: fields.ThumbMediaId } });
      rawContent = '[视频]';
    } else if (msgType === 'location') {
      const label = fields.Label || '';
      const x = fields.Location_X;
      const y = fields.Location_Y;
      parts.push({
        type: 'location',
        data: { label, x, y, scale: fields.Scale },
      });
      rawContent = `[位置] ${[label, `纬度 ${x}，经度 ${y}`].filter(Boolean).join('，')}`;
    } else if (msgType === 'link') {
      const title = fields.Title || '';
      const url = fields.Url || '';
      parts.push({ type: 'share', data: { title, description: fields.Description, url } });
      rawContent = `[链接] ${[title, fields.Description, url].filter(Boolean).join('\n')}`.trim();
    } else {
      return null;
    }

    return {
      id: fields.MsgId ? `message:${fields.MsgId}` : contentEventId(fields, fields.CreateTime),
      type: 'message',
      subType: 'private',
      platform: 'wechat_mp',
      botId,
      timestamp: createTime * 1000,
      sender: { userId: from, nickname: undefined, role: 'normal' },
      content: parts,
      rawContent,
      messageId: msgId,
      raw: fields,
    } satisfies MessageEvent;
  }

  async verifyWebhook(
    rawData: unknown,
    _headers: Record<string, string>,
    config: Record<string, unknown>,
    query?: Record<string, string>
  ): Promise<boolean> {
    if (typeof rawData !== 'string' || !query) return false;
    return processWechatMpWebhook(rawData, config, query).ok;
  }

  getWebhookResponse(_interaction?: unknown): WebhookResponse {
    const store = wechatMpPassiveReplyStorage.getStore();
    const text = [store?.text, store?.hint && WECHAT_MP_HINTS[store.hint]].filter(Boolean).join('\n\n');
    if (store && text) {
      try {
        const { inboundFields: to, card, image } = store;
        const plain =
          image?.text === text
            ? buildWechatMpPassiveImageXml(to, image.mediaId)
            : card?.text === text
              ? buildWechatMpPassiveCardXml(to, card)
              : buildWechatMpPassiveTextXml(to, text);
        const xml = store.encrypted
          ? buildWechatMpEncryptedPassiveXml(plain, store.token, store.encodingAESKey, store.appId)
          : plain;
        return {
          status: 200,
          body: xml,
          headers: { 'Content-Type': 'application/xml; charset=utf-8' },
        };
      } catch (e) {
        console.error('[WechatMp] encrypted passive reply build failed', e);
      }
    }
    return {
      status: 200,
      body: 'success',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    };
  }

  getSupportedFeatures(): AdapterFeature[] {
    return ['message', 'user', 'notice', 'file'];
  }
}
