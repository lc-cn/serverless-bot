import { z } from 'zod';
import type { Message, MessageEvent } from '@/types';

/** 回复里除了文字还能带的：一张图片、几个按钮。浏览器和服务端共用 */

export const MAX_BUTTONS = 6;
export const MAX_BUTTON_TEXT = 30;
/** Telegram 按钮带的内容最多 64 字节 */
const MAX_BUTTON_BYTES = 64;
export const MAX_IMAGE_BYTES = 512 * 1024;

export type ReplyButton = {
  text: string;
  /** 填了就打开网页；不填时，点一下等于对方说了这几个字 */
  url?: string;
  /**
   * 只由程序填：点一下会收到 tapped，不当成对方说的话。里面不要写隐私内容，收到后要核对是不是本人。
   * QQ 收不到点击时会退回文字按钮，公众号和网页聊天一直是文字按钮，所以只说出按钮上的字也要认得
   */
  data?: string;
  /** 只由程序填：点了是要说一句话。Discord 收不到普通私信，点了直接弹出表单，代替“继续说” */
  asks?: boolean;
};
export type ReplyExtras = { image?: string; buttons?: ReplyButton[] };

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** 客人能打开的网址。没有点的主机名（localhost）聊天平台会拒绝，整条消息都发不出去 */
const isPublicUrl = (url: string) => /^https?:\/\/[^\s<>"]+$/i.test(url) && URL.canParse(url) && new URL(url).hostname.includes('.');

/** 带编号的按钮交给平台时加上这个开头，和文字按钮分得开 */
const TAP = '#tap:';
/** 算上开头正好是 Telegram 的上限 */
export const MAX_TAP_BYTES = MAX_BUTTON_BYTES - TAP.length;
/** 点按钮时平台要还给我们的内容 */
export const callbackOf = ({ text, data }: ReplyButton) => (data === undefined ? text : TAP + data);
/** 收到的点击写进事件里：带编号的只给编号，其余的当成对方说了这几个字 */
export const clicked = (callback: string): Pick<MessageEvent, 'content' | 'rawContent' | 'tapped'> =>
  callback.startsWith(TAP)
    ? { content: [], rawContent: '', tapped: callback.slice(TAP.length) }
    : { content: callback ? [{ type: 'text', data: { text: callback } }] : [], rawContent: callback };

const goodText = (text: string) => Boolean(text.trim()) && text.trim().length <= MAX_BUTTON_TEXT && bytes(text.trim()) <= MAX_BUTTON_BYTES;

export const ImageIdSchema = z.string().regex(/^[a-f0-9]{32}\.jpg$/);
const ButtonSchema = z.object({
  text: z.string().trim().refine(goodText),
  url: z.string().trim().max(500).refine(isPublicUrl).optional(),
});
export const ReplyExtrasSchema = z.object({
  image: ImageIdSchema.optional(),
  buttons: z
    .array(ButtonSchema)
    .max(MAX_BUTTONS)
    .refine((list) => new Set(list.map((b) => b.text)).size === list.length)
    .optional(),
});
/** 画布上没填完也能保存 */
export const DraftExtrasSchema = z.object({
  image: ImageIdSchema.optional(),
  buttons: z.array(z.object({ text: z.string().max(MAX_BUTTON_TEXT), url: z.string().max(500).optional() })).max(MAX_BUTTONS).optional(),
});

/** 去掉空着的按钮；有没填好的返回 null */
export function cleanExtras(extras: ReplyExtras | undefined): ReplyExtras | null {
  const buttons = (extras?.buttons ?? [])
    .map(({ text, url }) => ({ text: text.trim(), ...(url === undefined ? {} : { url: url.trim() }) }))
    .filter((b) => b.text || b.url);
  const parsed = ReplyExtrasSchema.safeParse({ image: extras?.image, buttons: buttons.length ? buttons : undefined });
  if (!parsed.success) return null;
  return { ...(parsed.data.image ? { image: parsed.data.image } : {}), ...(parsed.data.buttons ? { buttons: parsed.data.buttons } : {}) };
}

export const hasExtras = (extras: ReplyExtras | undefined) => Boolean(extras?.image || extras?.buttons?.length);
export const imagePath = (id: string) => `/api/reply-images/${id}`;

/** 从消息里取出图片地址和按钮 */
export function extrasOf(message: Message): { image?: string; buttons: ReplyButton[] } {
  const image = message.find((s) => s.type === 'image')?.data as { url?: string } | undefined;
  const buttons = message.find((s) => s.type === 'buttons')?.data as { buttons?: ReplyButton[] } | undefined;
  return { image: image?.url || undefined, buttons: buttons?.buttons ?? [] };
}

/** 图片放在最前面，按钮放在最后面 */
export function withExtras(message: Message, extras: ReplyExtras, imageUrl: (id: string) => string): Message {
  // 太长时平台会拒收整条消息，早点发现
  if (extras.buttons?.some((b) => b.data !== undefined && (!b.data || bytes(b.data) > MAX_TAP_BYTES))) throw new Error('按钮的编号是空的或太长');
  return [
    ...(extras.image ? [{ type: 'image' as const, data: { url: imageUrl(extras.image) } }] : []),
    ...message,
    ...(extras.buttons?.length ? [{ type: 'buttons' as const, data: { buttons: extras.buttons } }] : []),
  ];
}
