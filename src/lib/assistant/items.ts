import { db } from '@/lib/data-layer';
import { insertIgnore } from '@/lib/notices/outbox';
import { digest, open, seal } from './seal';

/** 要做的和记下的。每次改都要带上看到的 seq，中间被别处改过就不改 */

export type Kind = 'todo' | 'note';
/** once 再叫一次，off 别催，on 一直催到做完 */
export type Nag = 'once' | 'off' | 'on';

export type Item = {
  id: string;
  personId: string;
  kind: Kind;
  /** 换了密钥读不出来时是 null */
  text: string | null;
  /** 转来的原文 */
  source: string | null;
  /** 怎么重复，格式由 todo 定。明文存，不能放内容 */
  repeat: unknown;
  anchorDay: number | null;
  occurrenceAt: number | null;
  remindAt: number | null;
  nextAt: number | null;
  nag: Nag;
  nagCount: number;
  seq: number;
  batch: string | null;
  dueAt: number | null;
  state: 'open' | 'queued' | 'done';
  doneAt: number | null;
  createdAt: number;
};

const sealOf = (id: string, what: 'text' | 'source') => `item:${id}:${what}`;
const num = (x: unknown) => (x == null ? null : Number(x));

export function toItem(row: Record<string, unknown>): Item {
  const id = String(row.id);
  return {
    id,
    personId: String(row.person_id),
    kind: row.kind as Kind,
    text: open(row.text_enc, sealOf(id, 'text')),
    source: open(row.source_enc, sealOf(id, 'source')),
    repeat: row.repeat_json == null ? null : JSON.parse(String(row.repeat_json)),
    anchorDay: num(row.anchor_day),
    occurrenceAt: num(row.occurrence_at),
    remindAt: num(row.remind_at),
    nextAt: num(row.next_at),
    nag: row.nag as Nag,
    nagCount: Number(row.nag_count),
    seq: Number(row.seq),
    batch: row.batch == null ? null : String(row.batch),
    dueAt: num(row.due_at),
    state: row.state as Item['state'],
    doneAt: num(row.done_at),
    createdAt: Number(row.created_at),
  };
}

/** 防止存爆的上限，不是套餐 */
export const MAX_OPEN: Record<Kind, number> = { todo: 200, note: 2000 };

/** 时间、重复这些可以改的。没写的不动 */
export type Timing = Partial<Pick<Item, 'repeat' | 'anchorDay' | 'occurrenceAt' | 'remindAt' | 'nextAt' | 'nag' | 'nagCount'>>;
export type Draft = Timing & { kind: Kind; text: string; source?: string | null };

const COLUMNS: Record<keyof Timing, string> = { repeat: 'repeat_json', anchorDay: 'anchor_day', occurrenceAt: 'occurrence_at', remindAt: 'remind_at', nextAt: 'next_at', nag: 'nag', nagCount: 'nag_count' };
const timingOf = (x: Timing) =>
  (Object.keys(COLUMNS) as (keyof Timing)[]).filter((k) => x[k] !== undefined).map((k) => ({ column: COLUMNS[k], value: k === 'repeat' ? (x.repeat === null ? null : JSON.stringify(x.repeat)) : x[k] }));

export const itemIdOf = (personId: string, op: string) => `i${digest('item', personId, op)}`;

/** op 是哪件事做的（见 registry 的 execute）。同一个 op 再来一次，返回原来那条，不会多一条。太多时返回 null */
export async function addItem(personId: string, op: string, draft: Draft): Promise<Item | null> {
  const id = itemIdOf(personId, op);
  const saved = await getItem(personId, id);
  if (saved) return saved;
  const count = await db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM assistant_items WHERE person_id = ? AND kind = ? AND state <> 'done'", [personId, draft.kind]);
  if (Number(count?.n ?? 0) >= MAX_OPEN[draft.kind]) return null;
  const timing = timingOf(draft);
  await db.execute(
    `${insertIgnore()} INTO assistant_items (id, person_id, kind, text_enc, source_enc, last_op, created_at${timing.map((t) => `, ${t.column}`).join('')}) VALUES (?, ?, ?, ?, ?, ?, ?${', ?'.repeat(timing.length)})`,
    [id, personId, draft.kind, seal(draft.text, sealOf(id, 'text')), draft.source ? seal(draft.source, sealOf(id, 'source')) : null, op, Date.now(), ...timing.map((t) => t.value)],
  );
  const item = await getItem(personId, id);
  if (!item) throw new Error('assistant item was not saved');
  return item;
}

/** 没做完的和记下的各有几条 */
export async function countItems(personId: string): Promise<Record<Kind, number>> {
  const rows = await db.query<{ kind: Kind; n: number }>("SELECT kind, COUNT(*) AS n FROM assistant_items WHERE person_id = ? AND state <> 'done' GROUP BY kind", [personId]);
  const of = (kind: Kind) => Number(rows.find((r) => r.kind === kind)?.n ?? 0);
  return { todo: of('todo'), note: of('note') };
}

/** 只找得到他自己的 */
export async function getItem(personId: string, id: string): Promise<Item | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM assistant_items WHERE id = ? AND person_id = ?', [id, personId]);
  return row && toItem(row);
}

/** 没做完的先叫的在前，没定时间的在后；记下的新的在前 */
export async function listItems(personId: string, kind: Kind, { done = false }: { done?: boolean } = {}): Promise<Item[]> {
  const order = kind === 'note' || done ? 'created_at DESC' : 'CASE WHEN COALESCE(remind_at, next_at) IS NULL THEN 1 ELSE 0 END, COALESCE(remind_at, next_at), created_at';
  const rows = await db.query<Record<string, unknown>>(`SELECT * FROM assistant_items WHERE person_id = ? AND kind = ? AND state ${done ? '=' : '<>'} 'done' ORDER BY ${order}`, [personId, kind]);
  return rows.map(toItem);
}

export type Change = Timing & { text?: string; /** done 做完了，open 又要做 */ state?: 'open' | 'done'; /** 改的只是以后的时间：已经排上、还没发出去的那次照发 */ keep?: true };
/** ok 改好了，或者同一件事上次已经改过；changed 中间被改过或又叫了一次；gone 已经删了 */
export type Changed = { result: 'ok' | 'changed' | 'gone'; item: Item | null };

const WHEN = ['repeat', 'occurrenceAt', 'remindAt', 'nextAt'] as const;

/**
 * 改一条。改了时间、做完了，排着没发的那条消息不再带它；只改文字和催不催，照样叫。
 * op 同 addItem，重来时不会做两遍。只记得住最后一个 op：一条消息里对同一条只能改一次，几样改动合在一起
 */
export async function changeItem(personId: string, id: string, { seq, op }: { seq: number; op: string }, change: Change): Promise<Changed> {
  const sets = timingOf(change);
  if (change.text !== undefined) sets.push({ column: 'text_enc', value: seal(change.text, sealOf(id, 'text')) });
  const retimed = !change.keep && WHEN.some((k) => change[k] !== undefined);
  if (change.state || retimed) {
    sets.push({ column: 'batch', value: null }, { column: 'due_at', value: null });
    // 没说做没做完时，正在排的退回去重新排，做完的还是做完
    if (change.state) sets.push({ column: 'state', value: change.state }, { column: 'done_at', value: change.state === 'done' ? Date.now() : null });
  }
  const requeue = retimed && !change.state ? "state = CASE WHEN state = 'queued' THEN 'open' ELSE state END, " : '';
  const { changes } = await db.execute(
    `UPDATE assistant_items SET ${sets.map((s) => `${s.column} = ?, `).join('')}${requeue}last_op = ?, seq = seq + 1 WHERE id = ? AND person_id = ? AND seq = ?${change.keep ? " AND state <> 'queued'" : ''}`,
    [...sets.map((s) => s.value), op, id, personId, seq],
  );
  const item = await getItem(personId, id);
  if (!item) return { result: 'gone', item };
  if (changes) return { result: 'ok', item };
  const row = await db.queryOne<{ last_op: string | null }>('SELECT last_op FROM assistant_items WHERE id = ?', [id]);
  return { result: row?.last_op === op ? 'ok' : 'changed', item };
}

/** 排着没发的那条消息里也不再有它，见 source.ts */
export const deleteItem = async (personId: string, id: string): Promise<boolean> => (await db.execute('DELETE FROM assistant_items WHERE id = ? AND person_id = ?', [id, personId])).changes > 0;
