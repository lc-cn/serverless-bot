import { z } from 'zod';
import type { Message } from '@/types';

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
};
export type ReplyExtras = { image?: string; buttons?: ReplyButton[] };

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** 客人能打开的网址。没有点的主机名（localhost）聊天平台会拒绝，整条消息都发不出去 */
const isPublicUrl = (url: string) => /^https?:\/\/[^\s<>"]+$/i.test(url) && URL.canParse(url) && new URL(url).hostname.includes('.');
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
  return [
    ...(extras.image ? [{ type: 'image' as const, data: { url: imageUrl(extras.image) } }] : []),
    ...message,
    ...(extras.buttons?.length ? [{ type: 'buttons' as const, data: { buttons: extras.buttons } }] : []),
  ];
}
