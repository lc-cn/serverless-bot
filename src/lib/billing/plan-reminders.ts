import { adapterRegistry } from '@/core';
import { getUserPermissions } from '@/lib/auth/admin';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { ownerPlace } from '@/lib/bots/owner-place';
import { getKvRedis } from '@/lib/data-layer';
import { hasPermission, storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { appendEvent, getEvent } from './orders/store';
import { getUserActivePlan, reminderStage, type UserActivePlan } from './plan';
import '@/adapters';

const KEEP_SEC = 10 * 86_400;
const TRIES = 3;

/** 发到主人收机器人提醒的地方。没有这样的地方时只在控制台里提醒 */
export async function remindExpiry(userId: string): Promise<void> {
  const plan = await getUserActivePlan(userId);
  const stage = reminderStage(plan);
  if (!stage || hasPermission(await getUserPermissions(userId), ['system:platform_settings'])) return;

  const id = `plan.reminder:${userId}:${plan.endedAt ?? plan.expiresAt}:${stage}`;
  if (await getEvent(id)) return;
  const bots = (await Promise.all((await storage.getBots(userId)).map(async (bot) => {
    const settings = await getBotSettings(bot.id);
    return { bot, settings, told: Boolean(adapterRegistry.get(bot.platform) && (settings.notifyUrl || (await ownerPlace(bot.id, settings)))) };
  }))).filter((x) => x.told);
  if (bots.length === 0) return;

  const kv = getKvRedis();
  // 几个进程同时检查时只有一个去发
  if ((await kv.set(id, 1, { nx: true, ex: KEEP_SEC })) == null) return;
  // 几个机器人都设置了时，发成一个就够
  for (const { bot, settings } of bots) {
    const text = write(stage, plan, settings.timezone, ownerReadsChinese(bot.name, settings));
    if (await tellOwner(adapterRegistry.get(bot.platform)!.getOrCreateBot(bot), settings, text)) {
      await appendEvent({ id, orderId: userId, type: 'plan.reminder', actor: 'system', payload: { stage, expiresAt: plan.expiresAt } });
      return;
    }
  }
  // 都没发成，下次再试
  if ((await kv.incr(`${id}:tries`, KEEP_SEC)) < TRIES) await kv.del(id);
}

/** 钉钉要求内容里有“机器人” */
function write(stage: '7d' | '1d' | 'ended', plan: UserActivePlan, timeZone: string, zh: boolean): string {
  const day = (at: number | null) =>
    at === null ? '' : new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: timeZone || 'UTC', month: zh ? 'long' : 'short', day: 'numeric' }).format(at);
  const [ends, pauses] = [day(plan.endedAt ?? plan.expiresAt), day(plan.graceEndsAt)];
  const head =
    stage === 'ended'
      ? zh
        ? `⏰ 你的机器人付费版已在 ${ends} 结束，内置 AI 改按免费版计算。到 ${pauses} 还没有续费的话，超过免费版数量的机器人会暂停。`
        : `⏰ Your bot (机器人) plan ended on ${ends}, and built-in AI now follows the free plan. If you haven’t renewed by ${pauses}, bots over the free limit are paused.`
      : zh
        ? `⏰ 你的机器人付费版将在 ${ends} 到期。提前续费，时间会接在后面。`
        : `⏰ Your bot (机器人) plan ends on ${ends}. If you renew early, the time is added to the end.`;
  const site = getPublicAppUrl();
  return site ? `${head}\n${site}/billing` : head;
}

