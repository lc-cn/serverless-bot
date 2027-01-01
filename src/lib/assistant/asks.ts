import type { ReplyButton } from '@/lib/bots/reply-extras';
import { db } from '@/lib/data-layer';
import { insertIgnore } from '@/lib/notices/outbox';
import { digest, openJson, seal } from './seal';
import type { Action } from './turns';

/** 要他点一下才做的事。只有本人点有用，一次有效；按钮里只有编号 */

export type Choice = { text: string; actions: Action[] };
/** common 是每个按钮都要用到的内容，只存一份，点了以后合进每件事里 */
type Common = Record<string, unknown>;
type Row = { id: string; choices: Choice[]; common: Common };

const LIFE_MS = 24 * 60 * 60_000;
export const ASK_TAP = 'a';
const sealOf = (id: string) => `ask:${id}`;
/** 同一件事建的，编号一样 */
export const askIdOf = (personId: string, op: string) => digest('ask', personId, op);
const read = (row: Record<string, unknown> | null): Row | null => {
  const saved = row && openJson<Omit<Row, 'id'>>(row.action_enc, sealOf(String(row.id)));
  return saved ? { id: String(row!.id), ...saved } : null;
};

/** 建一个，返回要放在消息下面的按钮。同一个 op 再来一次还是原来那个 */
export async function createAsk(personId: string, op: string, choices: Choice[], { lifeMs = LIFE_MS, common = {} }: { lifeMs?: number; common?: Common } = {}): Promise<ReplyButton[]> {
  const id = askIdOf(personId, op);
  const now = Date.now();
  await db.execute(`${insertIgnore()} INTO assistant_asks (id, person_id, action_enc, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`, [id, personId, seal(JSON.stringify({ choices, common }), sealOf(id)), now + lifeMs, now]);
  return choices.map(({ text }, i) => ({ text, data: `${ASK_TAP}:${id}:${i}` }));
}

/** 点了第几个。event 是哪条消息点的，同一条重来时还算数。过期、用过、不是他的返回 null */
export async function useAsk(personId: string, id: string, choice: number, event: string): Promise<Action[] | null> {
  const ask = read(await db.queryOne<Record<string, unknown>>('SELECT id, action_enc FROM assistant_asks WHERE id = ? AND person_id = ?', [id, personId]));
  const picked = ask?.choices[choice];
  if (!picked || !(await closeAsk(personId, id, `${event}:${choice}`))) return null;
  return picked.actions.map((action) => ({ ...ask.common, ...action }));
}

/** 用掉一个，以后再点就过期了。by 相同的再来一次还算数；已经被别的用掉、过期的返回 false */
export async function closeAsk(personId: string, id: string, by: string): Promise<boolean> {
  const now = Date.now();
  await db.execute('UPDATE assistant_asks SET used_at = ?, used_by = ? WHERE id = ? AND person_id = ? AND used_at IS NULL AND expires_at > ?', [now, by, id, personId, now]);
  const row = await db.queryOne<{ used_by: string | null }>('SELECT used_by FROM assistant_asks WHERE id = ? AND person_id = ?', [id, personId]);
  return row?.used_by === by;
}

/** 平台上没有带编号的按钮时，他发来的是按钮上的字：看最近一个还能点的里有没有 */
export async function askByWords(personId: string, said: string): Promise<{ id: string; choice: number } | null> {
  const ask = await latestAsk(personId, { open: true });
  const choice = ask?.choices.findIndex((c) => c.text === said.trim()) ?? -1;
  return ask && choice >= 0 ? { id: ask.id, choice } : null;
}

/** 最近问的那一句，不管点没点过；open 时只看还能点的 */
export async function latestAsk(personId: string, { open = false }: { open?: boolean } = {}): Promise<(Row & { used: boolean; createdAt: number }) | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    `SELECT id, action_enc, used_at, expires_at, created_at FROM assistant_asks WHERE person_id = ?${open ? ' AND used_at IS NULL AND expires_at > ?' : ''} ORDER BY created_at DESC, id LIMIT 1`,
    [personId, ...(open ? [Date.now()] : [])],
  );
  const ask = read(row);
  return ask && { ...ask, used: row!.used_at != null || Number(row!.expires_at) <= Date.now(), createdAt: Number(row!.created_at) };
}
