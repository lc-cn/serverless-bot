import { db } from '@/lib/data-layer';
import type { ScheduledTaskRun } from '@/types';
import { outcomeOf } from './deliver';
import { listTargets, resendable, toOutgoing } from './outbox';

export type LastResult = { at: number; outcome: ScheduledTaskRun['outcome']; error?: string; canResend: boolean };

/** 每条自动消息最近一次发得怎么样 */
export async function listResults(botIds: string[]): Promise<Map<string, LastResult>> {
  const out = new Map<string, LastResult>();
  if (!botIds.length) return out;
  const some = botIds.map(() => '?').join(', ');
  const rows = (
    await db.query<Record<string, unknown>>(
      `SELECT * FROM outgoing WHERE source_kind = 'notice' AND bot_id IN (${some}) AND status IN ('ready', 'done', 'late', 'cancelled')
         AND NOT EXISTS (SELECT 1 FROM outgoing n WHERE n.source_kind = 'notice' AND n.source_id = outgoing.source_id AND n.status IN ('ready', 'done', 'late', 'cancelled') AND n.created_at > outgoing.created_at)`,
      botIds,
    )
  ).map(toOutgoing);
  const [targets, resend] = await Promise.all([listTargets(rows.map((r) => r.id)), resendable('notice', botIds)]);
  for (const { id, source, status, reason, createdAt } of rows) {
    const list = targets.get(id) ?? [];
    const tried = list.some((t) => t.state !== 'skipped');
    const outcome = status === 'ready' ? 'running' : status === 'late' ? 'late' : status === 'cancelled' && !tried ? 'skipped' : outcomeOf(list);
    const error = list.find((t) => t.error && t.state !== 'sent' && t.state !== 'skipped')?.error ?? reason ?? undefined;
    out.set(source.id, { at: createdAt, outcome, error, canResend: resend.has(source.id) });
  }
  return out;
}
