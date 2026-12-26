import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';

/** 约好晚点再联系私聊里的某个人。流程里的“过一段时间再继续”和主人在客户资料里约的都在这里 */

export const FOLLOW_UP_LIMITS = { perPeer: 20, perBot: 5000, chars: 2000, days: 366 } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 提醒过、一直没人处理的，留这么久 */
const KEEP_FIRED_MS = 30 * DAY_MS;

/** 流程停在这里时已经知道的：对方当时说的话、名字、前面记下的内容 */
export type FlowState = { said: string; name: string; values: Record<string, string> };

export type FollowUp = {
  id: string;
  botId: string;
  peerId: string;
  dueAt: number;
  /** 对方中间说过话也照样做 */
  keeps: boolean;
  /** 已经提醒过主人 */
  fired: boolean;
} & ({ action: 'flow'; canvasId: string; node: string; state: FlowState } | { action: 'send' | 'remind'; text: string });

type Row = { id: string; bot_id: string; peer_id: string; action: FollowUp['action']; canvas_id: string | null; node_id: string | null; content: string; due_at: number; keeps: number; fired: number };

function toFollowUp(r: Row): FollowUp {
  const base = { id: r.id, botId: r.bot_id, peerId: r.peer_id, dueAt: Number(r.due_at), keeps: Boolean(Number(r.keeps)), fired: Boolean(Number(r.fired)) };
  return r.action === 'flow' ? { ...base, action: 'flow', canvasId: r.canvas_id ?? '', node: r.node_id ?? '', state: JSON.parse(r.content) } : { ...base, action: r.action, text: r.content };
}

const insert = (x: { botId: string; peerId: string; action: FollowUp['action']; canvasId?: string; node?: string; content: string; dueAt: number; keeps: boolean }) =>
  db.execute('INSERT INTO follow_ups (id, bot_id, peer_id, action, canvas_id, node_id, content, due_at, keeps, fired, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)', [
    generateId(),
    x.botId,
    x.peerId,
    x.action,
    x.canvasId ?? null,
    x.node ?? null,
    x.content,
    x.dueAt,
    x.keeps ? 1 : 0,
    Date.now(),
  ]);

const count = async (where: string, params: string[]) => Number((await db.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM follow_ups WHERE ${where}`, params))?.n ?? 0);

/** 流程走到“过一段时间再继续”。同一个人又走到同一步时重新算时间，不会收到两遍 */
export async function planFlow(x: { botId: string; peerId: string; canvasId: string; node: string; state: FlowState; dueAt: number; keeps: boolean }): Promise<void> {
  await db.execute('DELETE FROM follow_ups WHERE bot_id = ? AND peer_id = ? AND canvas_id = ? AND node_id = ?', [x.botId, x.peerId, x.canvasId, x.node]);
  if ((await count('bot_id = ?', [x.botId])) >= FOLLOW_UP_LIMITS.perBot) throw new Error('too many follow-ups are waiting');
  await insert({ ...x, action: 'flow', content: JSON.stringify(x.state) });
}

/** 主人约的。太多时返回 false */
export async function planByOwner(x: { botId: string; peerId: string; action: 'send' | 'remind'; text: string; dueAt: number; keeps: boolean }): Promise<boolean> {
  if ((await count("bot_id = ? AND peer_id = ? AND action <> 'flow'", [x.botId, x.peerId])) >= FOLLOW_UP_LIMITS.perPeer) return false;
  if ((await count('bot_id = ?', [x.botId])) >= FOLLOW_UP_LIMITS.perBot) return false;
  await insert({ ...x, content: x.text });
  return true;
}

export type FollowUpView = { id: string; action: FollowUp['action']; text: string; dueAt: number; keeps: boolean; fired: boolean };

/** 和这个人约好的，先到的在前。流程的写流程名称；已经停用或删掉的流程不会再走，不列 */
export async function listFollowUps(botId: string, peerId: string): Promise<FollowUpView[]> {
  const rows = await db.query<Row & { name: string | null }>(
    `SELECT f.*, c.name FROM follow_ups f LEFT JOIN bot_canvases c ON c.id = f.canvas_id AND c.enabled = 1
     WHERE f.bot_id = ? AND f.peer_id = ? AND (f.action <> 'flow' OR c.id IS NOT NULL) ORDER BY f.due_at LIMIT 50`,
    [botId, peerId],
  );
  return rows.map((r) => ({ id: r.id, action: r.action, text: r.action === 'flow' ? r.name! : r.content, dueAt: Number(r.due_at), keeps: Boolean(Number(r.keeps)), fired: Boolean(Number(r.fired)) }));
}

export const removeFollowUp = (botId: string, peerId: string, id: string) => db.execute('DELETE FROM follow_ups WHERE id = ? AND bot_id = ? AND peer_id = ?', [id, botId, peerId]);

/** 对方又说话了：说好“没再联系才发”的不发了。刚升级、还没执行数据库迁移时没有这张表，不影响回复 */
export const dropWhenHeard = (botId: string, peerId: string) =>
  db.execute("DELETE FROM follow_ups WHERE bot_id = ? AND peer_id = ? AND keeps = 0 AND action <> 'remind'", [botId, peerId]).then(
    () => undefined,
    (e) => console.warn('[follow-up] drop failed', e),
  );

/** 主人回了，或说不用回了：提醒过的这件事就算办完 */
export const finishReminders = (botId: string, peerId: string) =>
  db.execute('DELETE FROM follow_ups WHERE bot_id = ? AND peer_id = ? AND fired = 1', [botId, peerId]).then(
    () => undefined,
    (e) => console.warn('[follow-up] finish failed', e),
  );

export async function listDue(now: number, limit: number): Promise<FollowUp[]> {
  await db.execute('DELETE FROM follow_ups WHERE fired = 1 AND due_at < ?', [now - KEEP_FIRED_MS]);
  return (await db.query<Row>(`SELECT * FROM follow_ups WHERE fired = 0 AND due_at <= ? ORDER BY due_at LIMIT ${limit}`, [now])).map(toFollowUp);
}

/** 同一件事只让一个检查进程做，做之前先占下：中断了也不会发两遍 */
export async function claim({ id, action }: FollowUp): Promise<boolean> {
  const { changes } = await db.execute(action === 'remind' ? 'UPDATE follow_ups SET fired = 1 WHERE id = ? AND fired = 0' : 'DELETE FROM follow_ups WHERE id = ?', [id]);
  return changes > 0;
}
