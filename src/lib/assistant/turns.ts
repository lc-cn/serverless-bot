import { db } from '@/lib/data-layer';
import { insertIgnore } from '@/lib/notices/outbox';
import { digest, open, openJson, seal } from './seal';

/** 最近说过的话，也用来认出平台重发的消息：定下来要做的事先存好再做，重来时照着做 */

/** 要做的一件事，用绝对时间。do 是“谁.做什么”，例如 t.add，点前面是 registry 里那一家的 key */
export type Action = { do: string } & Record<string, unknown>;
/** 先做 actions，回执由做的人写；say 接在后面，没有要做的事时只说 say */
export type Plan = { actions: Action[]; say?: string };

export const TALK_MS = 24 * 60 * 60_000;
const MAX_ROWS = 20;

const idOf = (personId: string, event: string, role: string) => digest('turn', personId, event, role);
/** 平台的事件编号里可能有账号，也可能很长 */
export const eventKey = (eventId: string) => digest('event', eventId);

async function add(personId: string, event: string, role: 'user' | 'assistant', text: string, external: boolean): Promise<void> {
  const id = idOf(personId, event, role);
  await db.execute(`${insertIgnore()} INTO assistant_turns (id, person_id, event_id, role, text_enc, external, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, personId, event, role, seal(text, `turn:${id}`), external ? 1 : 0, Date.now()]);
}

/** 开始处理一条消息。answered：以前已经答完了；plan：上次定下来、还没答完的 */
export async function beginTurn(personId: string, event: string, text: string, external: boolean): Promise<{ answered: boolean; plan: Plan | null }> {
  await add(personId, event, 'user', text, external);
  const rows = await db.query<Record<string, unknown>>('SELECT id, role, action_enc FROM assistant_turns WHERE person_id = ? AND event_id = ?', [personId, event]);
  const mine = rows.find((r) => r.role === 'user');
  if (!mine) throw new Error('assistant turn was not saved');
  return { answered: rows.some((r) => r.role === 'assistant'), plan: openJson<Plan>(mine.action_enc, `plan:${mine.id}`) };
}

/** 存下要做的事，返回存着的那份：已经存过的以先存的为准 */
export async function savePlan(personId: string, event: string, plan: Plan, external: boolean): Promise<Plan> {
  const id = idOf(personId, event, 'user');
  await db.execute('UPDATE assistant_turns SET action_enc = ?, external = ? WHERE id = ? AND action_enc IS NULL', [seal(JSON.stringify(plan), `plan:${id}`), external ? 1 : 0, id]);
  const row = await db.queryOne<{ action_enc: string | null }>('SELECT action_enc FROM assistant_turns WHERE id = ?', [id]);
  const saved = openJson<Plan>(row?.action_enc, `plan:${id}`);
  if (!saved) throw new Error('assistant plan was not saved');
  return saved;
}

/** 答完了。external：话里有别人写的内容，不带进后面的对话 */
export async function endTurn(personId: string, event: string, said: string, external: boolean): Promise<void> {
  await add(personId, event, 'assistant', said, external);
  const rows = await db.query<{ id: string }>('SELECT id FROM assistant_turns WHERE person_id = ? ORDER BY created_at DESC, id DESC', [personId]);
  const old = rows.slice(MAX_ROWS).map((r) => r.id);
  if (old.length) await db.execute(`DELETE FROM assistant_turns WHERE id IN (${old.map(() => '?').join(', ')})`, old);
}

/** 前面聊过的，旧的在前，不含这一条和别人写的内容 */
export async function recentTalk(personId: string, event: string): Promise<{ role: 'user' | 'assistant'; text: string }[]> {
  const rows = await db.query<Record<string, unknown>>('SELECT id, role, text_enc FROM assistant_turns WHERE person_id = ? AND event_id <> ? AND external = 0 AND created_at > ? ORDER BY created_at, role DESC', [personId, event, Date.now() - TALK_MS]);
  return rows.flatMap((r) => {
    const text = open(r.text_enc, `turn:${r.id}`);
    return text ? [{ role: r.role as 'user' | 'assistant', text }] : [];
  });
}

/** 紧挨着的前一条：他说了什么，和是哪一条。是别人写的内容时 text 是 null。太久的不算 */
export async function justBefore(personId: string, event: string, withinMs = TALK_MS): Promise<{ event: string; text: string | null; at: number } | null> {
  const row = await db.queryOne<Record<string, unknown>>("SELECT id, event_id, text_enc, external, created_at FROM assistant_turns WHERE person_id = ? AND role = 'user' AND event_id <> ? AND created_at > ? ORDER BY created_at DESC, id LIMIT 1", [personId, event, Date.now() - withinMs]);
  return row && { at: Number(row.created_at), event: String(row.event_id), text: Number(row.external) ? null : open(row.text_enc, `turn:${row.id}`) };
}
