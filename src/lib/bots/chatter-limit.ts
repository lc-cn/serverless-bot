import { getKvRedis } from '@/lib/data-layer';
import type { BotEvent } from '@/types';
import { getBotSettings, type BotSettings } from './bot-settings';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 那个时区的今天，例如 2026-12-25 */
function today(timeZone: string): string {
  const format = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(Date.now());
  try {
    return format(timeZone);
  } catch {
    return format('Asia/Shanghai');
  }
}

/** 那个人今天问的次数存在哪 */
const usedKey = (botId: string, timezone: string, chatter: string) => `bots:ai-daily:${botId}:${today(timezone)}:${chatter}`;
const seenKey = (botId: string, eventId: string) => `bots:ai-daily-event:${botId}:${eventId}`;

/** 没有答成，把刚才算的那一次还给他 */
export async function refundChatterAi(botId: string, event: BotEvent): Promise<void> {
  const chatter = event.type === 'message' && event.platform !== 'sandbox' ? event.sender?.userId : null;
  if (!chatter || !event.id) return;
  try {
    const { aiDailyLimit, timezone } = await getBotSettings(botId);
    const kv = getKvRedis();
    if (!aiDailyLimit || Number(await kv.get(seenKey(botId, event.id))) !== 1) return;
    const key = usedKey(botId, timezone, chatter);
    await kv.set(key, Math.max(0, Number((await kv.get<number>(key)) ?? 0) - 1), { ex: DAY_MS / 1000 });
    await kv.del(seenKey(botId, event.id));
  } catch (e) {
    console.warn('[chatter-limit] 退回失败', e);
  }
}

/** 到点运行时合成的事件，编号都以它开头 */
export const TIMED_EVENT_PREFIX = 'canvas:';

/**
 * 记一次 AI 提问，超过主人给每个人设的每日次数时返回 false。
 * 同一条消息只记一次：重试或流程里有几个 AI 步骤都不多算。读写出错时放行。
 */
export async function allowChatterAi(botId: string, event: BotEvent, settings?: Promise<BotSettings>): Promise<boolean> {
  const chatter = event.type === 'message' && event.platform !== 'sandbox' ? event.sender?.userId : null;
  // 到点运行的画布不是有人提问
  if (!chatter || event.id?.startsWith(TIMED_EVENT_PREFIX)) return true;
  try {
    const { aiDailyLimit, timezone } = await (settings ?? getBotSettings(botId));
    if (aiDailyLimit === 0) return true;
    const kv = getKvRedis();
    const ttl = DAY_MS / 1000;
    const key = usedKey(botId, timezone, chatter);
    const seen = seenKey(botId, event.id);
    const allowed = await kv.get<number>(seen);
    if (allowed != null) return Number(allowed) === 1;
    // 被拒绝的不累加，主人调高上限后当天就能继续问
    const used = Number((await kv.get<number>(key)) ?? 0);
    const ok = used < aiDailyLimit && (await kv.incr(key, ttl)) <= aiDailyLimit;
    await kv.set(seen, ok ? 1 : 0, { ex: ttl });
    return ok;
  } catch (e) {
    console.warn('[chatter-limit] 计数失败，本次放行', e);
    return true;
  }
}
