import type { Bot } from '@/core/bot';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { db, getKvRedis } from '@/lib/data-layer';
import { claimTrialNotice, listCommunities, type Community } from './communities';
import { listGroupSettings } from './settings';
import { groupLabel } from './label';

/** 清理违规的试运行：满一天或记下三条，就告诉主人可以正式开始了 */

export const TRIAL_MS = 24 * 60 * 60_000;
export const TRIAL_HITS = 3;
/** 查不到身份、只好记下来的，写在 delete_result 里，不算试运行的命中 */
export const ROLE_UNKNOWN = 'role_unknown';
const DAY_SEC = 24 * 60 * 60;
/** 谁都能把机器人拉进自己的群，不能让人借此刷通知 */
const PER_DAY = 10;
const SHOWN = 5;

/** 试运行以来记下了几条 */
export async function countTrialHits(botId: string, { id, trialSince }: Pick<Community, 'id' | 'trialSince'>): Promise<number> {
  const row = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM community_actions WHERE bot_id = ? AND community_id = ? AND trial = 1 AND delete_result IS NULL AND at >= ?', [botId, id, trialSince ?? 0]);
  return Number(row?.n ?? 0);
}

async function tell(bot: Bot, settings: BotSettings, ready: Community[]): Promise<void> {
  const today = `groups:trial:${bot.id}:${Math.floor(Date.now() / 1000 / DAY_SEC)}`;
  // 今天说够了的先不占，明天再说
  if (Number((await getKvRedis().get(today)) ?? 0) >= PER_DAY) return;
  const mine: Community[] = [];
  for (const c of ready) if (await claimTrialNotice(bot.id, c.id)) mine.push(c);
  if (!mine.length) return;
  await getKvRedis().incr(today, DAY_SEC);
  const zh = ownerReadsChinese(bot.name, settings);
  const lines = await Promise.all(
    mine.slice(0, SHOWN).map(async (c) => {
      const count = await countTrialHits(bot.id, c);
      const name = groupLabel(bot.platform, c, zh);
      return zh ? `「${name}」记下 ${count} 条` : `“${name}”: ${count} message(s) noted`;
    }),
  );
  if (mine.length > SHOWN) lines.push(zh ? `另外还有 ${mine.length - SHOWN} 个群` : `and ${mine.length - SHOWN} more`);
  const told = await tellOwner(
    bot,
    settings,
    zh
      ? `🧹 机器人「${bot.name}」的清理违规试运行得差不多了，现在还没有真的删消息：\n${lines.join('\n')}\n去控制台的「群管理」看看记下的对不对，没问题就点「正式开始」。`
      : `🧹 Your bot (机器人) “${bot.name}” has finished a trial of Cleanup. Nothing has been deleted yet:\n${lines.join('\n')}\nCheck what it noted under Groups in the console, then choose Start for real.`,
  );
  // 没通知到的，下次再试
  if (!told) for (const c of mine) await db.execute('UPDATE communities SET notified_at = NULL WHERE bot_id = ? AND community_id = ?', [bot.id, c.id]);
}

/** 试运行里又记下一条 */
export async function noteTrialHit(bot: Bot, settings: BotSettings, community: Community): Promise<void> {
  if (community.notifiedAt === null && (await countTrialHits(bot.id, community)) >= TRIAL_HITS) await tell(bot, settings, [community]);
}

const LOOK_EVERY_MS = 10 * 60_000;
const MAX_BOTS = 5_000;
const looked = new Map<string, number>();

/** 群里有人说话时顺便看看有没有群试运行满了一天；一个机器人十分钟看一次，几个群一起说 */
export async function checkTrials(bot: Bot, settings: BotSettings, now = Date.now()): Promise<void> {
  if (now - (looked.get(bot.id) ?? 0) < LOOK_EVERY_MS) return;
  if (looked.size >= MAX_BOTS) looked.clear();
  looked.set(bot.id, now);
  const due = (await listCommunities(bot.id)).filter((c) => c.liveAt === null && c.notifiedAt === null && c.trialSince !== null && now - c.trialSince >= TRIAL_MS);
  if (!due.length) return;
  const { shared, own } = await listGroupSettings(bot.id);
  const ready = due.filter((c) => (own.find((x) => x.communityId === c.id)?.settings ?? shared).cleanup.enabled);
  if (ready.length) await tell(bot, settings, ready);
}
