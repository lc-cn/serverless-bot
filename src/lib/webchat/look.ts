import { z } from 'zod';
import { ImageIdSchema } from '@/lib/bots/reply-extras';

/** 网页聊天窗口的外观，以及窗口里写的商家和机器人信息。浏览器和服务端共用 */

export const MAX_QUESTIONS = 6;
export const MAX_QUESTION = 30;
/** 访客发来的图片存在缓存里，比回复里的图片小，浏览器会先缩到这么大 */
export const MAX_VISITOR_IMAGE_BYTES = 256 * 1024;
const text = (max: number) => z.string().trim().max(max).default('');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** 只收 http 和 https，别的（如 javascript:）点了会在页面里运行 */
const isWebUrl = (url: string) => /^https?:\/\/[^\s<>"]+$/i.test(url) && URL.canParse(url);

export const WebChatSchema = z.object({
  /** 主色，按钮、标题栏和对方说的话用它 */
  color: z.string().regex(/^#[0-9a-f]{6}$/).default('#0b7c8e'),
  theme: z.enum(['light', 'dark', 'auto']).default('light'),
  corners: z.enum(['round', 'soft', 'square']).default('soft'),
  size: z.enum(['small', 'medium', 'large']).default('medium'),
  position: z.enum(['right', 'left']).default('right'),
  /** 按钮离页面边上多远 */
  offsetX: z.number().int().min(0).max(200).default(20),
  offsetY: z.number().int().min(0).max(300).default(20),
  icon: z.enum(['chat', 'headset', 'question']).default('chat'),
  /** 按钮上的字，空着时只有图标 */
  launcherText: text(12),
  /** 按钮旁边弹出的一句话 */
  teaser: text(80),
  /** 商家 */
  title: text(40),
  subtitle: text(60),
  logo: ImageIdSchema.optional(),
  about: text(500),
  phone: text(40),
  email: z.union([z.literal(''), z.email().max(100)]).default(''),
  address: text(120),
  website: z.string().trim().max(300).refine((url) => !url || isWebUrl(url)).default(''),
  hours: z.object({ days: z.array(z.number().int().min(0).max(6)).min(1).max(7), from: time, to: time, timezone: z.string().max(64) }).optional(),
  /** 机器人 */
  botName: text(20),
  avatar: ImageIdSchema.optional(),
  questions: z.array(z.string().trim().min(1).max(MAX_QUESTION)).max(MAX_QUESTIONS).default([]),
  placeholder: text(40),
  allowImages: z.boolean().default(true),
});
export type WebChatLook = z.infer<typeof WebChatSchema>;

/** 主色上的字用白的还是黑的，哪个看得清用哪个 */
export function inkOn(color: string): '#ffffff' | '#111827' {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= 3.6 ? '#ffffff' : '#111827';
}

/** 现在在不在营业时间里；没填时返回 null。to 比 from 早表示开到第二天 */
export function isOpenNow(hours: WebChatLook['hours'], now = Date.now()): boolean | null {
  if (!hours) return null;
  let parts: Record<string, string>;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: hours.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]),
    );
  } catch {
    return null;
  }
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const at = `${parts.hour}:${parts.minute}`;
  const { days, from, to } = hours;
  if (from === to) return days.includes(day);
  if (from < to) return days.includes(day) && at >= from && at < to;
  return (days.includes(day) && at >= from) || (days.includes((day + 6) % 7) && at < to);
}

export const chatPath = (botId: string) => `/chat/${encodeURIComponent(botId)}`;
