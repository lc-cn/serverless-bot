import { getUserPermissions } from '@/lib/auth/admin';
import { db } from '@/lib/data-layer';
import { hasPermission } from '@/lib/persistence';
import { readPlatformSettings } from '@/lib/platform-settings';
import { getUserActivePlan } from './plan';

interface OwnBot {
  id: string;
  name: string;
  platform: string;
  /** 主人自己没有停用 */
  enabled: boolean;
  paused: boolean;
}

/** 先建的在前 */
export async function listOwnBots(userId: string): Promise<OwnBot[]> {
  const rows = await db.query<Record<string, unknown>>('SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at, id', [userId]);
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), platform: String(r.platform), enabled: Number(r.enabled) === 1, paused: Boolean(r.plan_paused_at) }));
}

/** 付费版到期、又过了宽限期的用户能同时运行几个机器人；不用限制时返回 null */
export async function runningLimit(userId: string): Promise<number | null> {
  if ((await getUserActivePlan(userId)).stage !== 'expired') return null;
  const { maxBotsPerUser } = await readPlatformSettings();
  if (maxBotsPerUser === 0) return null;
  return hasPermission(await getUserPermissions(userId), ['system:platform_settings']) ? null : maxBotsPerUser;
}

const marks = (list: unknown[]) => list.map(() => '?').join(', ');

/**
 * 让暂停的机器人和套餐对得上，可以重复执行。不改主人自己的 enabled。
 * 超过上限时，先暂停主人自己停用了的，再暂停后建的；有空位时反过来恢复。主人换过保留哪几个的，照他选的来。
 */
export async function syncBotPauses(userId: string): Promise<void> {
  const limit = await runningLimit(userId);
  const bots = (await listOwnBots(userId)).sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const paused = bots.filter((b) => b.paused);
  const running = bots.filter((b) => !b.paused);
  const free = limit === null ? paused.length : Math.max(0, limit - running.length);
  const resume = paused.slice(0, free).map((b) => b.id);
  const pause = limit === null ? [] : running.slice(limit).map((b) => b.id);
  if (resume.length) await db.execute(`UPDATE bots SET plan_paused_at = NULL WHERE owner_id = ? AND id IN (${marks(resume)})`, [userId, ...resume]);
  if (pause.length) await db.execute(`UPDATE bots SET plan_paused_at = ? WHERE owner_id = ? AND id IN (${marks(pause)}) AND plan_paused_at IS NULL`, [Date.now(), userId, ...pause]);
}

/** 主人换成保留这几个。数量超过上限或不是他的，返回 false */
export async function keepBots(userId: string, ids: string[]): Promise<boolean> {
  const limit = await runningLimit(userId);
  const own = new Set((await listOwnBots(userId)).map((b) => b.id));
  const keep = [...new Set(ids)];
  if (limit === null || keep.length === 0 || keep.length > limit || keep.some((id) => !own.has(id))) return false;
  // 一条语句换好，中途不会多出或少掉
  await db.execute(
    `UPDATE bots SET plan_paused_at = CASE WHEN id IN (${marks(keep)}) THEN NULL ELSE COALESCE(plan_paused_at, ?) END WHERE owner_id = ?`,
    [...keep, Date.now(), userId],
  );
  // 选的不够数时，用先建的补上
  await syncBotPauses(userId);
  return true;
}

/** 权益刚有变化：马上暂停或恢复，不用等定时任务。失败时定时任务会再做 */
export async function syncBotPausesOf(subject: string): Promise<void> {
  try {
    const rows = await db.query<{ user_id: string }>("SELECT user_id FROM oauth_accounts WHERE provider = 'profilehub' AND provider_account_id = ?", [subject]);
    for (const { user_id } of rows) await syncBotPauses(user_id);
  } catch (error) {
    console.error('[billing] 更新机器人的暂停状态失败', error);
  }
}

/** 买过付费版的，和还有机器人暂停着的用户。从来没买过的不受影响 */
export async function listPlanUsers(): Promise<string[]> {
  const [buyers, paused] = await Promise.all([
    db.query<{ id: string }>(
      `SELECT DISTINCT a.user_id AS id FROM oauth_accounts a JOIN accesshub_purchases p ON p.subject = a.provider_account_id
       WHERE a.provider = 'profilehub'`,
    ),
    db.query<{ id: string }>('SELECT DISTINCT owner_id AS id FROM bots WHERE plan_paused_at IS NOT NULL AND owner_id IS NOT NULL'),
  ]);
  return [...new Set([...buyers, ...paused].map((r) => r.id))];
}
