import { createHash } from 'node:crypto';
import { db, getKvRedis } from '@/lib/data-layer';
import { messageRowId } from '@/lib/persistence/chat-store';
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
  const base = { id: r.id, botId: r.bot_id, peerId: r.peer_id, dueAt: Number(r.due_at), keeps: Boolean(Number(r.keeps)), fired: Number(r.fired) > 0 };
  return r.action === 'flow' ? { ...base, action: 'flow', canvasId: r.canvas_id ?? '', node: r.node_id ?? '', state: JSON.parse(r.content) } : { ...base, action: r.action, text: r.content };
}

const insert = (x: { id?: string; botId: string; peerId: string; action: FollowUp['action']; canvasId?: string; node?: string; content: string; dueAt: number; keeps: boolean }) =>
  db.execute('REPLACE INTO follow_ups (id, bot_id, peer_id, action, canvas_id, node_id, content, due_at, keeps, fired, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)', [
    x.id ?? generateId(),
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
  // 约不下了也要接着回答他，不当成出错
  if ((await count('bot_id = ?', [x.botId])) >= FOLLOW_UP_LIMITS.perBot) return console.warn('[follow-up] too many are waiting', { botId: x.botId });
  // 同一个人、同一步编号固定，连着来的两句同时走到这里也只留一份
  const id = createHash('sha256').update(JSON.stringify([x.botId, x.peerId, x.canvasId, x.node])).digest('hex');
  await insert({ ...x, id, action: 'flow', content: JSON.stringify(x.state) });
}

/** 主人约的。太多时返回 false */
export async function planByOwner(x: { botId: string; peerId: string; action: 'send' | 'remind'; text: string; dueAt: number; keeps: boolean }): Promise<boolean> {
  if ((await count("bot_id = ? AND peer_id = ? AND action <> 'flow' AND fired < 2", [x.botId, x.peerId])) >= FOLLOW_UP_LIMITS.perPeer) return false;
  if ((await count('bot_id = ?', [x.botId])) >= FOLLOW_UP_LIMITS.perBot) return false;
  await insert({ ...x, content: x.text });
  return true;
}

export type FollowUpView = { id: string; action: FollowUp['action']; text: string; dueAt: number; keeps: boolean; fired: boolean };

/** 和这个人约好的，先到的在前。流程的写流程名称；已经停用或删掉的流程不会再走，不列 */
export async function listFollowUps(botId: string, peerId: string): Promise<FollowUpView[]> {
  const rows = await db.query<Row & { name: string | null }>(
    `SELECT f.*, c.name FROM follow_ups f LEFT JOIN bot_canvases c ON c.id = f.canvas_id AND c.enabled = 1
     WHERE f.bot_id = ? AND f.peer_id = ? AND f.fired < 2 AND (f.action <> 'flow' OR c.id IS NOT NULL) ORDER BY f.due_at LIMIT 50`,
    [botId, peerId],
  );
  return rows.map((r) => ({ id: r.id, action: r.action, text: r.action === 'flow' ? r.name! : r.content, dueAt: Number(r.due_at), keeps: Boolean(Number(r.keeps)), fired: Number(r.fired) === 1 }));
}

export const removeFollowUp = (botId: string, peerId: string, id: string) => db.execute('DELETE FROM follow_ups WHERE id = ? AND bot_id = ? AND peer_id = ?', [id, botId, peerId]);

/** 对方又说话了：说好“没再联系才发”的不发了。刚升级、还没执行数据库迁移时没有这张表，不影响回复 */
export const dropWhenHeard = (botId: string, peerId: string) =>
  db.execute("DELETE FROM follow_ups WHERE bot_id = ? AND peer_id = ? AND keeps = 0 AND action <> 'remind'", [botId, peerId]).then(
    () => undefined,
    (e) => console.warn('[follow-up] drop failed', e),
  );

const settledKey = (botId: string, peerId: string) => `follow-up:settled:${botId}:${peerId}`;
const SETTLED_SEC = 3 * 24 * 60 * 60;

/** 刚把资料填齐（例如下了单）：这几天不再问他“昨天的事还需要帮忙吗” */
export const noteSettled = (botId: string, peerId: string) =>
  getKvRedis()
    .set(settledKey(botId, peerId), 1, { ex: SETTLED_SEC })
    .then(
      () => undefined,
      (e) => console.warn('[follow-up] note settled failed', e),
    );
export const isSettled = async (botId: string, peerId: string) => (await getKvRedis().get(settledKey(botId, peerId)).catch(() => null)) != null;

/** 主人回了，或说不用回了：提醒过的这件事就算办完 */
export async function finishReminders(botId: string, peerId: string): Promise<void> {
  try {
    // 只留这一次办完的，点错了才知道该放回哪些
    await db.execute('DELETE FROM follow_ups WHERE bot_id = ? AND peer_id = ? AND fired = 2', [botId, peerId]);
    await db.execute('UPDATE follow_ups SET fired = 2 WHERE bot_id = ? AND peer_id = ? AND fired = 1', [botId, peerId]);
  } catch (e) {
    console.warn('[follow-up] finish failed', e);
  }
}

/** 点错了“不用回了”：刚才办完的放回去 */
export const reopenReminders = async (botId: string, peerId: string) =>
  void (await db.execute('UPDATE follow_ups SET fired = 1 WHERE bot_id = ? AND peer_id = ? AND fired = 2', [botId, peerId]));

/** 这句话之后，他有没有又说过别的 */
export const hasSaidMore = async (platform: string, botId: string, peerId: string, messageId: string) =>
  Boolean(
    await db.queryOne(
      `SELECT id FROM messages WHERE platform = ? AND bot_id = ? AND peer_type = 'contact' AND peer_id = ? AND role = 'user'
         AND created_at > (SELECT created_at FROM messages WHERE id = ?) LIMIT 1`,
      [platform, botId, peerId, messageRowId(platform, botId, 'contact', peerId, messageId)],
    ),
  );

/** 晚了这么久才轮到（例如服务停过），流程里的不再发，免得说得莫名其妙 */
export const TOO_LATE_MS = DAY_MS;
/** 停用的机器人：流程里的不做了，主人约的等它重新启用 */
const READY = "f.fired = 0 AND f.due_at <= ? AND (b.enabled = 1 OR f.action = 'flow')";

/** 到时间的，每个主人最多取几件：谁约得多都不耽误别人 */
export async function listDue(now: number, perOwner: number): Promise<FollowUp[][]> {
  await db.execute('DELETE FROM follow_ups WHERE fired > 0 AND due_at < ?', [now - KEEP_FIRED_MS]);
  await db.execute("DELETE FROM follow_ups WHERE action = 'flow' AND due_at < ?", [now - TOO_LATE_MS]);
  const owners = await db.query<{ owner: string }>(`SELECT DISTINCT COALESCE(b.owner_id, '') AS owner FROM follow_ups f JOIN bots b ON b.id = f.bot_id WHERE ${READY}`, [now]);
  return Promise.all(
    owners.map(async ({ owner }) =>
      (await db.query<Row>(`SELECT f.* FROM follow_ups f JOIN bots b ON b.id = f.bot_id WHERE ${READY} AND COALESCE(b.owner_id, '') = ? ORDER BY f.due_at LIMIT ${perOwner}`, [now, owner])).map(toFollowUp),
    ),
  );
}

/** 同一件事只让一个检查进程做，做之前先占下：中断了也不会发两遍 */
export async function claim({ id, action, dueAt }: FollowUp): Promise<boolean> {
  const { changes } = await db.execute(action === 'remind' ? 'UPDATE follow_ups SET fired = 1 WHERE id = ? AND fired = 0 AND due_at = ?' : 'DELETE FROM follow_ups WHERE id = ? AND due_at = ?', [id, dueAt]);
  return changes > 0;
}
