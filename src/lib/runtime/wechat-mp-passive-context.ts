import { AsyncLocalStorage } from 'node:async_hooks';

/** 同步 Webhook 内由流程「发送消息」写入，供 getWebhookResponse 输出被动回复 */
export interface WechatMpPassiveReplyStore {
  inboundFields: Record<string, string>;
  token: string;
  appId: string;
  encodingAESKey: string;
  /** 收到的是密文，回复也要加密 */
  encrypted: boolean;
  /** 还能随本次响应回复；超过微信的等待时间或改为异步处理后，改走客服消息接口 */
  open: boolean;
  /** 要随本次响应回复的文字 */
  text?: string;
  /** 要回复的只有 text 这一条时，改用图文卡片 */
  card?: { text: string; title: string; description: string; image: string; url: string };
  /** 要回复的只有 text 这一条，而且就是一张图片 */
  image?: { text: string; mediaId: string };
  /** 告诉对方还有内容没发：答案还没出来，或一条放不下 */
  hint?: 'slow' | 'more';
  /** 没有请求来取，改用别的办法送达；存下时排在它后面的部分之前 */
  unclaimed?: boolean;
}

/** 一次响应里能放的文字（字节）：微信上限 2048，留出提示语的位置 */
export const MAX_PASSIVE_BYTES = 2048 - 150;

export const wechatMpPassiveReplyStorage = new AsyncLocalStorage<WechatMpPassiveReplyStore>();
