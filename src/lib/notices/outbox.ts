import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { finishScheduledTaskRun } from '@/lib/persistence/data';
import { generateId } from '@/lib/shared/utils';
import type { Message } from '@/types';
import type { Target } from './targets';

/**
 * 要主动发出去的消息先写进 outgoing，再由 deliver.ts 发。
 * 数据库没有事务，所以每一步都能重做：写一行 → 补齐收件人 → 改成 ready。中途断了，下一分钟接着做。
 */

/** 每种来源的规矩和文案在 sources.ts */
export type SourceKind = 'schedule' | 'canvas' | 'notice' | 'assistant';
export type Source = { kind: SourceKind; id: string };
/** open 还在收内容；filling 正在写收件人；ready 可以发；late 晚了没发，主人可以补发 */
export type OutgoingStatus = 'open' | 'filling' | 'ready' | 'done' | 'late' | 'cancelled';
/** unknown：说不准有没有送到，不再发；partial：长内容只发出了前面几段；late：过了时间没发 */
export type TargetState = 'todo' | 'sending' | 'sent' | 'failed' | 'blocked' | 'partial' | 'unknown' | 'late' | 'skipped';

export type Body = {
  message: Message;
  /** 发给个人的写法，和群里的不一样时才有：群里遮住手机号这些 */
  full?: Message;
  targets: Target[];
  /** 主人自己写的：@ 全体有效，{名字} 换成对方的名字。外面来的内容不能这样 */
  byOwner?: boolean;
  /** 聊天记录里只写这一句，不写原文 */
  note?: string;
  /** 聊天记录里什么都不写 */
  private?: boolean;
};

export type Outgoing = {
  id: string;
  botId: string;
  source: Source;
  key: string;
  body: Body | null;
  total: number;
  sendAfter: number;
  expiresAt: number;
  status: OutgoingStatus;
  reason: string | null;
  createdAt: number;
};

export type OutgoingTarget = { position: number; target: Target; state: TargetState; error: string | null; sentAt: number | null };

/** 主人点“现在补发”另建的一行，来源停用了也照发 */
const RETRY = 'retry:';
export const isRetry = ({ key }: Pick<Outgoing, 'key'>) => key.startsWith(RETRY);

export const insertIgnore = () => (getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE');
const sealOf = (id: string) => `outgoing:${id}`;

/** 换了加密密钥以后读不出来的，当成没有内容，不能卡住后面的 */
function openBody(id: string, sealed: unknown): Body | null {
  if (!sealed) return null;
  try {
    return JSON.parse(openString(String(sealed), sealOf(id))) as Body;
  } catch {
    console.error('[notices] cannot read a saved message', { id });
    return null;
  }
}

export function toOutgoing(row: Record<string, unknown>): Outgoing {
  const id = String(row.id);
  return {
    id,
    botId: String(row.bot_id),
    source: { kind: row.source_kind as SourceKind, id: String(row.source_id) },
    key: String(row.dedupe_key),
    body: openBody(id, row.body_enc),
    total: Number(row.total),
    sendAfter: Number(row.send_after),
    expiresAt: Number(row.expires_at),
    status: row.status as OutgoingStatus,
    reason: row.reason == null ? null : String(row.reason),
    createdAt: Number(row.created_at),
  };
}

export async function getOutgoing(id: string): Promise<Outgoing | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM outgoing WHERE id = ?', [id]);
  return row && toOutgoing(row);
}

type NewOutgoing = { botId: string; source: Source; /** 同一个来源的同一次用同一个，只会发一次 */ key: string; body: Body | null; sendAfter?: number; expiresAt: number };

/** 写一行；已经有了就返回原来那行。没写进去时抛出，调用的人不能当成已经排好 */
async function insert({ botId, source, key, body, sendAfter, expiresAt }: NewOutgoing, status: OutgoingStatus): Promise<{ row: Outgoing; isNew: boolean }> {
  const id = generateId();
  const now = Date.now();
  await db.execute(
    `${insertIgnore()} INTO outgoing (id, bot_id, source_kind, source_id, dedupe_key, body_enc, total, send_after, expires_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, botId, source.kind, source.id, key, body && sealString(JSON.stringify(body), sealOf(id)), body?.targets.length ?? 0, sendAfter ?? now, expiresAt, status, now],
  );
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM outgoing WHERE source_kind = ? AND source_id = ? AND dedupe_key = ?', [source.kind, source.id, key]);
  if (!row) throw new Error('outgoing was not saved');
  return { row: toOutgoing(row), isNew: row.id === id };
}

/** 开一条还在收内容的，正文和收件人等关上以后再写。isNew 是 false 时是别人开的 */
export const openOutgoing = (input: Omit<NewOutgoing, 'body'>): Promise<{ row: Outgoing; isNew: boolean }> => insert({ ...input, body: null }, 'open');

/** 不再收新内容 */
export const closeOutgoing = (id: string) => db.execute("UPDATE outgoing SET status = 'filling' WHERE id = ? AND status = 'open'", [id]);

/** 写上正文。已经写过的不改，几个人同时写也以第一份为准 */
export const setBody = (id: string, body: Body) =>
  db.execute("UPDATE outgoing SET body_enc = ?, total = ? WHERE id = ? AND status = 'filling' AND body_enc IS NULL", [sealString(JSON.stringify(body), sealOf(id)), body.targets.length, id]);

let bothTables = false;

/** 排好要发的一条，返回编号。中途断了再调一次会接着做，不会多发 */
export async function enqueue(input: NewOutgoing & { body: Body }): Promise<string> {
  // 数据库迁移执行到一半时可能只有第一张表：那时抛出，由调用的人直接发，不能两边都发
  if (!bothTables) await db.queryOne('SELECT position FROM outgoing_targets LIMIT 1');
  bothTables = true;
  const { row } = await insert(input, 'filling');
  await fillTargets(row);
  return row.id;
}

/** 写上收件人，改成可以发。收件人以存下来的那份为准，和谁来做、做几遍都没关系 */
export async function fillTargets(row: Outgoing): Promise<void> {
  if (row.status !== 'filling') return;
  // 换了密钥读不出来的，不能每分钟都卡在这里
  if (!row.body) return cancelOne(row.id, row.source.kind, 'unreadable');
  for (const [position, target] of row.body.targets.entries()) {
    await db.execute(`${insertIgnore()} INTO outgoing_targets (outgoing_id, position, target_json, state, next_at) VALUES (?, ?, ?, 'todo', ?)`, [row.id, position, JSON.stringify(target), row.sendAfter]);
  }
  await startRun(row);
  await db.execute("UPDATE outgoing SET status = 'ready' WHERE id = ? AND status = 'filling'", [row.id]);
}

/** 定时消息的发送记录，和 outgoing 用同一个编号。要在能发之前写好，不然发完时没有地方写结果 */
async function startRun(row: Outgoing): Promise<void> {
  if (row.source.kind !== 'schedule') return;
  await db.execute(
    `${insertIgnore()} INTO scheduled_task_runs (id, task_id, owner_id, trace_id, started_at, finished_at, outcome, error_message)
     SELECT ?, id, owner_id, NULL, ?, NULL, 'running', NULL FROM scheduled_tasks WHERE id = ?`,
    [row.id, row.createdAt, row.source.id],
  );
}

/** 晚了没发，记下来等主人决定要不要补发。每个来源只留最近一次。body 为空的是流程，补发时重新运行 */
export async function saveLate(input: NewOutgoing): Promise<Outgoing | null> {
  const { row } = await insert(input, 'late');
  // 停机前已经排好了，只是没来得及发：由 deliver.ts 按过期处理
  if (row.status !== 'late') return null;
  await startRun(row);
  if (row.source.kind === 'schedule') await finishScheduledTaskRun(row.id, { finishedAt: Date.now(), outcome: 'late' });
  await dropOldLate(row);
  return row;
}

export async function dropOldLate({ id, source }: Outgoing): Promise<void> {
  const old = await db.query<{ id: string }>("SELECT id FROM outgoing WHERE source_kind = ? AND source_id = ? AND status = 'late' AND id <> ?", [source.kind, source.id, id]);
  for (const row of old) await deleteRow(row.id);
}

/** 里面什么都没有的一条，不留下。别人已经写好正文的不动 */
export const dropOutgoing = async (id: string): Promise<void> => void (await db.execute("DELETE FROM outgoing WHERE id = ? AND status = 'filling' AND body_enc IS NULL", [id]));

async function deleteRow(id: string): Promise<void> {
  await db.execute('DELETE FROM outgoing_targets WHERE outgoing_id = ?', [id]);
  await db.execute('DELETE FROM outgoing WHERE id = ?', [id]);
}

export async function listTargets(outgoingIds: string[]): Promise<Map<string, OutgoingTarget[]>> {
  const out = new Map<string, OutgoingTarget[]>();
  if (!outgoingIds.length) return out;
  const rows = await db.query<Record<string, unknown>>(
    `SELECT outgoing_id, position, target_json, state, error, sent_at FROM outgoing_targets WHERE outgoing_id IN (${outgoingIds.map(() => '?').join(', ')}) ORDER BY outgoing_id, position`,
    outgoingIds,
  );
  for (const row of rows) {
    const id = String(row.outgoing_id);
    const item = { position: Number(row.position), target: JSON.parse(String(row.target_json)) as Target, state: row.state as TargetState, error: row.error == null ? null : String(row.error), sentAt: row.sent_at == null ? null : Number(row.sent_at) };
    out.set(id, [...(out.get(id) ?? []), item]);
  }
  return out;
}

/** 来源改了、停用了或删了：还没发的不再发，晚了没发的也不能再补 */
export async function cancelOutgoing({ kind, id }: Source, reason: string): Promise<void> {
  // 一句话改完：一条条改时，还没改到的可能正好发出去。
  // 已经有结果的也改：里面没收到的那几个，不能再按改之前的内容补发。补发时机器人停着、本来还能再补的，也不能再补了
  await db.execute("UPDATE outgoing SET status = 'cancelled', reason = ? WHERE source_kind = ? AND source_id = ? AND (status <> 'cancelled' OR reason = 'botOff')", [reason, kind, id]);
  const all = "SELECT id FROM outgoing WHERE source_kind = ? AND source_id = ? AND status = 'cancelled'";
  await db.execute(`UPDATE outgoing_targets SET state = 'skipped' WHERE state = 'todo' AND outgoing_id IN (${all})`, [kind, id]);
  if (kind !== 'schedule') return;
  await db.execute(
    `UPDATE scheduled_task_runs SET finished_at = ?, outcome = CASE WHEN EXISTS (SELECT 1 FROM outgoing_targets t WHERE t.outgoing_id = scheduled_task_runs.id AND t.state = 'sent') THEN 'partial' ELSE 'skipped' END, error_message = ?
     WHERE outcome = 'running' AND id IN (${all})`,
    [Date.now(), reason, kind, id],
  );
}

/** 用户在流程里改了内容：用到这个流程的定时消息也算改过 */
export async function cancelForJob(jobId: string): Promise<void> {
  const tasks = await db.query<{ id: string }>('SELECT id FROM scheduled_tasks WHERE job_id = ?', [jobId]);
  for (const { id } of tasks) await cancelOutgoing({ kind: 'schedule', id }, 'edited');
}

export async function cancelOne(id: string, kind: SourceKind, reason: string): Promise<void> {
  const { changes } = await db.execute("UPDATE outgoing SET status = 'cancelled', reason = ? WHERE id = ? AND status <> 'cancelled'", [reason, id]);
  if (!changes) return;
  await db.execute("UPDATE outgoing_targets SET state = 'skipped' WHERE outgoing_id = ? AND state = 'todo'", [id]);
  if (kind !== 'schedule') return;
  // 已经发出去几个的，照实写；正在发的那个，发完以后 deliver.ts 再改一次
  const targets = (await listTargets([id])).get(id) ?? [];
  const sent = targets.filter((t) => t.state === 'sent').length;
  await db.execute("UPDATE scheduled_task_runs SET finished_at = ?, outcome = ?, error_message = ? WHERE id = ? AND outcome = 'running'", [Date.now(), sent ? 'partial' : 'skipped', reason, id]);
}

/** 取消了、一个都没发出去的，写上新的正文再发。几处同时来、中途断了都没关系 */
export async function revive(id: string, body: Body, expiresAt: number): Promise<void> {
  // 还是取消的才删：别处已经重新排上的不动。取消到一半断了的，收件人还写着 todo
  await db.execute("DELETE FROM outgoing_targets WHERE outgoing_id = ? AND state IN ('skipped', 'todo') AND EXISTS (SELECT 1 FROM outgoing o WHERE o.id = ? AND o.status = 'cancelled')", [id, id]);
  await db.execute("UPDATE outgoing SET status = 'filling', reason = NULL, body_enc = ?, total = ?, send_after = ?, expires_at = ? WHERE id = ? AND status = 'cancelled'", [sealString(JSON.stringify(body), sealOf(id)), body.targets.length, Date.now(), expiresAt, id]);
  const row = await getOutgoing(id);
  if (row) await fillTargets(row);
}

/** 删掉一个来源排过的全部消息 */
export async function deleteOutgoing({ kind, id }: Source): Promise<void> {
  await db.execute('DELETE FROM outgoing_targets WHERE outgoing_id IN (SELECT id FROM outgoing WHERE source_kind = ? AND source_id = ?)', [kind, id]);
  await db.execute('DELETE FROM outgoing WHERE source_kind = ? AND source_id = ?', [kind, id]);
}

const RESENDABLE: TargetState[] = ['failed', 'blocked', 'late'];
/** 确定没收到、还能补的。dropped 见 isDropped；自己退订的不算 */
export const isMissed = ({ state, error }: Pick<OutgoingTarget, 'state' | 'error'>, dropped = false) => RESENDABLE.includes(state) || (dropped && state === 'skipped' && error !== 'optedOut');

/** 补发的这几条里，哪些在补之前已经有人收到了，最晚是什么时候收到的。补发又没成时，不能说成谁都没收到 */
export async function reachedBefore(rows: readonly Pick<Outgoing, 'id' | 'key'>[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let from = new Map(rows.filter(isRetry).map((r) => [r.id, r.key.slice(RETRY.length)]));
  // 补发的没成，可以再补，一层层往前找
  for (let i = 0; i < 20 && from.size; i++) {
    const ids = [...new Set(from.values())];
    const [targets, keys] = await Promise.all([
      listTargets(ids),
      db.query<{ id: string; dedupe_key: string }>(`SELECT id, dedupe_key FROM outgoing WHERE id IN (${ids.map(() => '?').join(', ')})`, ids),
    ]);
    const keyOf = new Map(keys.map((k) => [String(k.id), String(k.dedupe_key)]));
    const next = new Map<string, string>();
    for (const [id, before] of from) {
      const key = keyOf.get(before) ?? '';
      const got = (targets.get(before) ?? []).filter((t) => t.state === 'sent' || t.state === 'partial');
      if (got.length) out.set(id, Math.max(...got.map((t) => t.sentAt ?? 0)));
      else if (isRetry({ key })) next.set(id, key.slice(RETRY.length));
    }
    from = next;
  }
  return out;
}

async function latestOf({ kind, id }: Source): Promise<Outgoing | null> {
  const row = await db.queryOne<Record<string, unknown>>("SELECT * FROM outgoing WHERE source_kind = ? AND source_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", [kind, id]);
  return row && toOutgoing(row);
}

/**
 * 主人点了“现在补发”：只发给确定没收到的。连点几下也只发一次。
 * run 表示这是一个流程，要重新运行，已经占住，别的请求不会再运行；null 表示没有可以补发的。
 */
export async function resend(source: Source, lifeMs: number): Promise<'queued' | 'run' | null> {
  const last = await latestOf(source);
  return last && resendRow(last, lifeMs);
}

/** 补发排上以后机器人又停了：这次没补成，还能再补。因为别的取消的不行，例如主人改过内容 */
const isDropped = (row: Pick<Outgoing, 'status' | 'key' | 'reason'>) => row.status === 'cancelled' && isRetry(row) && row.reason === 'botOff';

async function resendRow(last: Outgoing, lifeMs: number): Promise<'queued' | 'run' | null> {
  const dropped = isDropped(last);
  if (!last || (last.status !== 'late' && last.status !== 'done' && !dropped)) return null;
  if (!last.body) {
    const { changes } = await db.execute("UPDATE outgoing SET status = 'done', reason = 'retried' WHERE id = ? AND status = 'late'", [last.id]);
    return changes ? 'run' : null;
  }
  const states = (await listTargets([last.id])).get(last.id);
  const targets = last.status === 'late' && !states ? last.body.targets : (states ?? []).filter((t) => isMissed(t, dropped)).map((t) => t.target);
  if (!targets.length) return null;
  await enqueue({ botId: last.botId, source: last.source, key: `${RETRY}${last.id}`, body: { ...last.body, targets }, expiresAt: Date.now() + lifeMs });
  return 'queued';
}

const DAY_MS = 24 * 60 * 60_000;
/**
 * 一天里没发成、也没补过的，新的在前。自动消息每一条说的都是不同的事，后来的发成了，前面没成的也要说。
 * each：每个来源最多看最近几条，一个来源一直发不成也不会挤掉别的
 */
export async function listUnsent(kind: SourceKind, botIds: string[], { sourceId, each = 10 }: { sourceId?: string; each?: number } = {}): Promise<Outgoing[]> {
  if (!botIds.length) return [];
  // 先去掉补过的再数最近几条，不然补成的会把没补成的挤掉。retry: 后面是原来那条的编号
  const rows = await db.query<Record<string, unknown>>(
    `SELECT * FROM (SELECT o.*, ROW_NUMBER() OVER (PARTITION BY o.source_id ORDER BY o.created_at DESC, o.id DESC) AS nth FROM outgoing o
       WHERE o.source_kind = ? AND o.bot_id IN (${botIds.map(() => '?').join(', ')}) AND o.created_at > ?${sourceId ? ' AND o.source_id = ?' : ''}
         AND ((o.status = 'cancelled' AND o.reason = 'botOff' AND o.dedupe_key LIKE 'retry:%')
           OR (o.status IN ('done', 'late') AND EXISTS (SELECT 1 FROM outgoing_targets t WHERE t.outgoing_id = o.id AND t.state IN ('failed', 'blocked', 'late'))))
         AND NOT EXISTS (SELECT 1 FROM outgoing r WHERE r.source_kind = o.source_kind AND r.source_id = o.source_id AND r.dedupe_key LIKE 'retry:%' AND SUBSTR(r.dedupe_key, 7) = o.id)) x
     WHERE nth <= ? ORDER BY created_at DESC, id DESC`,
    [kind, ...botIds, Date.now() - DAY_MS, ...(sourceId ? [sourceId] : []), each],
  );
  return rows.map(toOutgoing);
}

/** 补发一个来源所有没发成的，先发早的 */
export async function resendUnsent(source: Source, botId: string, lifeMs: number): Promise<number> {
  let queued = 0;
  for (const row of (await listUnsent(source.kind, [botId], { sourceId: source.id, each: 200 })).reverse()) if (await resendRow(row, lifeMs)) queued++;
  return queued;
}

/** 哪些来源现在可以补发。kinds 里只放自己的 */
export async function resendable(kind: SourceKind, botIds: string[]): Promise<Map<string, { at: number; status: OutgoingStatus }>> {
  const out = new Map<string, { at: number; status: OutgoingStatus }>();
  if (!botIds.length) return out;
  const some = botIds.map(() => '?').join(', ');
  const rows = await db.query<Record<string, unknown>>(
    `SELECT o.source_id, o.status, o.reason, o.dedupe_key, o.created_at, (SELECT COUNT(*) FROM outgoing_targets t WHERE t.outgoing_id = o.id AND (t.state IN ('failed', 'blocked', 'late') OR (t.state = 'skipped' AND o.status = 'cancelled' AND COALESCE(t.error, '') <> 'optedOut'))) AS missed
     FROM outgoing o WHERE o.source_kind = ? AND o.bot_id IN (${some})
       AND NOT EXISTS (SELECT 1 FROM outgoing n WHERE n.source_kind = o.source_kind AND n.source_id = o.source_id AND n.created_at > o.created_at)`,
    [kind, ...botIds],
  );
  for (const row of rows) {
    const status = row.status as OutgoingStatus;
    const dropped = status === 'cancelled' && String(row.dedupe_key).startsWith(RETRY) && row.reason === 'botOff';
    if (status === 'late' || ((status === 'done' || dropped) && Number(row.missed) > 0)) out.set(String(row.source_id), { at: Number(row.created_at), status });
  }
  return out;
}

/** 排过的消息留 7 天，发送记录留 90 天 */
const KEEP_MS = 7 * DAY_MS;
const KEEP_RUNS_MS = 90 * DAY_MS;
const STUCK_MS = 60 * 60_000;

/** 每小时清一次 */
export async function purgeOutgoing(now = Date.now()): Promise<void> {
  // 运行到一半程序停了的流程，不能一直写着“进行中”
  await db.execute("UPDATE scheduled_task_runs SET finished_at = ?, outcome = 'error', error_message = 'interrupted' WHERE outcome = 'running' AND started_at < ?", [now, now - STUCK_MS]);
  await db.execute('DELETE FROM scheduled_task_runs WHERE started_at < ?', [now - KEEP_RUNS_MS]);
  await db.execute('DELETE FROM outgoing_targets WHERE outgoing_id IN (SELECT id FROM outgoing WHERE created_at < ? AND expires_at < ?)', [now - KEEP_MS, now]);
  await db.execute('DELETE FROM outgoing WHERE created_at < ? AND expires_at < ?', [now - KEEP_MS, now]);
}
