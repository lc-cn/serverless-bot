import { adapterRegistry } from '@/core';
import { getUserPermissions } from '@/lib/auth/admin';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { hasPermission, storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { appendEvent } from './orders/store';
import { getUserActivePlan, reminderStage, type UserActivePlan } from './plan';
import '@/adapters';

/** 发到主人收机器人提醒的地方。没有设置过的只在控制台里提醒 */
export async function remindExpiry(userId: string): Promise<void> {
  const plan = await getUserActivePlan(userId);
  const stage = reminderStage(plan);
  if (!stage || hasPermission(await getUserPermissions(userId), ['system:platform_settings'])) return;

  let claimed = false;
  // 几个机器人都设置了时，发成一个就够
  for (const bot of await storage.getBots(userId)) {
    const settings = await getBotSettings(bot.id);
    const adapter = adapterRegistry.get(bot.platform);
    if (!adapter || !(settings.notifyTo || settings.notifyUrl)) continue;
    claimed ||= await appendEvent({
      id: `plan.reminder:${userId}:${plan.expiresAt}:${stage}`,
      orderId: userId,
      type: 'plan.reminder',
      actor: 'system',
      payload: { stage, expiresAt: plan.expiresAt },
    });
    if (!claimed) return;
    const text = write(stage, plan, settings.timezone, ownerReadsChinese(bot.name, settings));
    if (await tellOwner(adapter.getOrCreateBot(bot), settings, text)) return;
  }
}

/** 钉钉要求内容里有“机器人” */
function write(stage: '7d' | '1d' | 'ended', plan: UserActivePlan, timeZone: string, zh: boolean): string {
  const day = (at: number) => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: timeZone || 'UTC', month: zh ? 'long' : 'short', day: 'numeric' }).format(at);
  const [ends, pauses] = [day(plan.expiresAt!), plan.graceEndsAt === null ? '' : day(plan.graceEndsAt)];
  const head =
    stage === 'ended'
      ? zh
        ? `⏰ 你的机器人付费版已在 ${ends} 到期。${pauses} 前续费不受影响，之后超过免费版数量的机器人会暂停。`
        : `⏰ Your bot (机器人) plan ended on ${ends}. Renew by ${pauses} to keep everything running. After that, bots over the free limit are paused.`
      : zh
        ? `⏰ 你的机器人付费版将在 ${ends} 到期。提前续费，时间会接在后面。`
        : `⏰ Your bot (机器人) plan ends on ${ends}. If you renew early, the time is added to the end.`;
  const site = getPublicAppUrl();
  return site ? `${head}\n${site}/billing` : head;
}

