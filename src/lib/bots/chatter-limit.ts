import { getKvRedis } from '@/lib/data-layer';
import type { BotEvent } from '@/types';
import { getBotSettings } from './bot-settings';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 按北京时间的零点重新计算 */
const DAY_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 到点运行时合成的事件，编号都以它开头 */
export const TIMED_EVENT_PREFIX = 'canvas:';

/**
 * 记一次 AI 提问，超过主人给每个人设的每日次数时返回 false。
 * 同一条消息只记一次：重试或流程里有几个 AI 步骤都不多算。读写出错时放行。
 */
export async function allowChatterAi(botId: string, event: BotEvent): Promise<boolean> {
  // 到点运行的画布不是有人提问
  const timed = event.id.startsWith(TIMED_EVENT_PREFIX);
  const chatter = !timed && event.type === 'message' && event.platform !== 'sandbox' ? event.sender?.userId : null;
  if (!chatter) return true;
  try {
    const { aiDailyLimit } = await getBotSettings(botId);
    if (aiDailyLimit === 0) return true;
    const kv = getKvRedis();
    const ttl = DAY_MS / 1000;
    const day = Math.floor((Date.now() + DAY_OFFSET_MS) / DAY_MS);
    const key = `bots:ai-daily:${botId}:${day}:${chatter}`;
    const seen = `bots:ai-daily-event:${botId}:${event.id}`;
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
