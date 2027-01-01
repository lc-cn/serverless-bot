import type { Target } from './targets';

/**
 * Telegram 每个群一分钟最多 20 条，企业微信、钉钉的群地址也是 20 条。QQ 在它自己的适配器里排队。
 * https://core.telegram.org/bots/faq
 */
const MINUTE_MS = 60_000;
const PER_PLACE = 20;

const sent = ((globalThis as { __noticePace?: Map<string, number[]> }).__noticePace ??= new Map<string, number[]>());

const placeOf = (botId: string, platform: string, target: Target) =>
  target.type === 'hook' ? `hook:${target.id}` : platform === 'telegram' && target.type === 'group' ? `${botId}:${target.id}` : null;

/** 还要等多久才能往这里发，0 表示现在就能发 */
export function paceWait(botId: string, platform: string, target: Target, now = Date.now()): number {
  const place = placeOf(botId, platform, target);
  const recent = place ? (sent.get(place) ?? []).filter((at) => now - at < MINUTE_MS) : [];
  return recent.length < PER_PLACE ? 0 : recent[recent.length - PER_PLACE] + MINUTE_MS - now;
}

export function notePaced(botId: string, platform: string, target: Target, now = Date.now()): void {
  const place = placeOf(botId, platform, target);
  if (!place) return;
  for (const [key, times] of sent) if (now - times.at(-1)! >= MINUTE_MS) sent.delete(key);
  sent.set(place, [...(sent.get(place) ?? []).filter((at) => now - at < MINUTE_MS), now]);
}
