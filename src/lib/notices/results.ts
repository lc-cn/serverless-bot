import { db } from '@/lib/data-layer';
import type { ScheduledTaskRun } from '@/types';
import { outcomeOf } from './deliver';
import { isDropped, isMissed, listTargets, listUnsent, reachedBefore, toOutgoing, type OutgoingTarget } from './outbox';

/** missed：只发出一部分时，谁没收到 */
export type LastResult = { at: number; outcome: ScheduledTaskRun['outcome']; error?: string; missed?: string[] };
export type NoticeResult = LastResult & { canResend: boolean };

const nameOf = ({ target }: OutgoingTarget) => target.name || target.id;

/** 说给主人听的样子。before：补发之前已经有人收到了 */
function tell({ at, outcome, error }: LastResult, targets: readonly OutgoingTarget[], { before, dropped }: { before: boolean; dropped: boolean }): LastResult {
  // 补发时剩下的都退订了，就没有谁要补了
  if (before && outcome === 'skipped' && targets.length && targets.every((t) => t.error === 'optedOut')) outcome = 'ok';
  else if (before && outcome !== 'ok' && outcome !== 'running') outcome = 'partial';
  const missed = outcome === 'partial' ? targets.filter((t) => isMissed(t, dropped)).map(nameOf) : [];
  // 攒成一条的，真正发出去比开始攒晚一两分钟
  const sentAt = outcome === 'ok' || outcome === 'partial' ? Math.max(0, ...targets.map((t) => t.sentAt ?? 0)) : 0;
  return { at: sentAt || at, outcome, error, ...(missed.length ? { missed } : {}) };
}

/** 每条自动消息最近一次发得怎么样。一天里有没发成、没补过的，先说那一次 */
export async function listResults(botIds: string[]): Promise<Map<string, NoticeResult>> {
  const out = new Map<string, NoticeResult>();
  if (!botIds.length) return out;
  const some = botIds.map(() => '?').join(', ');
  const rows = (
    await db.query<Record<string, unknown>>(
      `SELECT * FROM outgoing WHERE source_kind = 'notice' AND bot_id IN (${some}) AND status IN ('ready', 'done', 'late', 'cancelled')
         AND NOT EXISTS (SELECT 1 FROM outgoing n WHERE n.source_kind = 'notice' AND n.source_id = outgoing.source_id AND n.status IN ('ready', 'done', 'late', 'cancelled') AND n.created_at > outgoing.created_at)`,
      botIds,
    )
  ).map(toOutgoing);
  // 新的在前，放在后面的会盖住前面的，所以倒过来
  const unsent = (await listUnsent('notice', botIds)).reverse();
  const failing = new Set(unsent.map((r) => r.id));
  const all = [...rows, ...unsent];
  const [targets, before] = await Promise.all([listTargets([...new Set(all.map((r) => r.id))]), reachedBefore(all)]);
  for (const row of all) {
    const { id, source, status, reason, createdAt } = row;
    const list = targets.get(id) ?? [];
    const tried = list.some((t) => t.state !== 'skipped');
    const outcome = status === 'ready' ? 'running' : status === 'late' ? 'late' : status === 'cancelled' && !tried ? 'skipped' : outcomeOf(list);
    const error = list.find((t) => t.error && t.state !== 'sent' && t.state !== 'skipped')?.error ?? reason ?? (outcome === 'skipped' ? 'optedOut' : undefined);
    const last = tell({ at: createdAt, outcome, error }, list, { before: before.has(id), dropped: isDropped(row) });
    out.set(source.id, { ...last, canResend: failing.has(id) });
  }
  return out;
}

/** 定时消息最近一次的运行记录，补上谁没收到、什么时候发出去的。收件人的结果只留 7 天，更早的照记录写 */
export async function describeRuns(runs: ReadonlyMap<string, ScheduledTaskRun>): Promise<Map<string, LastResult>> {
  const plain = ([task, run]: [string, ScheduledTaskRun]): [string, LastResult] => [task, { at: run.startedAt, outcome: run.outcome, error: run.errorMessage }];
  const ids = [...runs.values()].map((r) => r.id);
  if (!ids.length) return new Map();
  try {
    const rows = (await db.query<Record<string, unknown>>(`SELECT * FROM outgoing WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)).map(toOutgoing);
    const rowOf = new Map(rows.map((r) => [r.id, r]));
    const [targets, before] = await Promise.all([listTargets(ids), reachedBefore(rows)]);
    return new Map(
      [...runs].map((entry) => {
        const [task, last] = plain(entry);
        const row = rowOf.get(entry[1].id);
        return [task, row ? tell(last, targets.get(row.id) ?? [], { before: before.has(row.id), dropped: isDropped(row) }) : last];
      }),
    );
  } catch {
    // 还没执行数据库迁移时没有这些表
    return new Map([...runs].map(plain));
  }
}
