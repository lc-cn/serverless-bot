import { db } from '@/lib/data-layer';
import { listItems, type Item } from '../items';
import { isPending, isUncalled } from './timing';
import { HOUR } from './time';

/** 他说的是哪一条 */

const plain = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** calledAt：最近一次真的叫他是什么时候。推迟、改过以后没有了 */
export type Todo = Item & { calledAt: number | null };

const TOGETHER_MS = 10 * 60_000;
const atOf = (x: Todo) => x.calledAt ?? x.occurrenceAt ?? 0;

/** 原定的时间到了、还没做完的，最近叫的那一批。前后脚叫的几件算一批 */
export function calledOf(items: Todo[], now: number): Todo[] {
  const pending = items.filter((x) => isPending(x, now)).sort((a, b) => atOf(b) - atOf(a));
  const [last] = pending;
  return last ? pending.filter((x) => atOf(last) - atOf(x) <= TOGETHER_MS) : [];
}

/** 同上，只算一天以内的。很久以前没做完的，不能因为一句“好了”就算做完 */
export const freshCalled = (items: Todo[], now: number): Todo[] => calledOf(items, now).filter((x) => now - atOf(x) < 24 * HOUR);

/** 一天以内叫过、还没做完的全部 */
export const allFresh = (items: Todo[], now: number): Todo[] => items.filter((x) => isPending(x, now) && now - atOf(x) < 24 * HOUR);

/** 引用了我们说过的话：里面提到的那几条 */
export function quotedIn<T extends Item>(items: T[], quote: string): T[] {
  const said = plain(quote);
  const found = items.filter((x) => x.text && plain(x.text) && said.includes(plain(x.text)));
  // “买牛奶”和“买牛奶和面包”都在时，只算长的那条
  return found.filter((x) => !found.some((y) => y !== x && y.text !== x.text && plain(y.text!).includes(plain(x.text!))));
}

/** 最近设的、改的那几条，和到点叫过的比，哪个更近算哪个 */
export async function lastOf(personId: string, items: Todo[], event: string, now: number, /** 只看上一句，中间说过别的就不猜 */ strict = false): Promise<Todo[]> {
  const [turns, ops] = await Promise.all([
    db.query<{ event_id: string; created_at: number }>("SELECT event_id, created_at FROM assistant_turns WHERE person_id = ? AND role = 'user' AND event_id <> ? ORDER BY created_at DESC, id DESC LIMIT 10", [personId, event]),
    db.query<{ id: string; last_op: string | null }>("SELECT id, last_op FROM assistant_items WHERE person_id = ? AND kind = 'todo'", [personId]),
  ]);
  const called = calledOf(items, now);
  const calledAt = Math.max(0, ...called.map(atOf));
  for (const turn of turns) {
    if (calledAt > Number(turn.created_at)) return called;
    const ids = ops.filter((x) => x.last_op?.startsWith(`${turn.event_id}:`)).map((x) => x.id);
    const found = items.filter((x) => ids.includes(x.id));
    if (found.length || strict) return found;
  }
  return called;
}

/** 上一句刚设、刚改的，还没叫过。重复的只算新设的：做完一次、等着下一次的也没叫过，但他说的不是它 */
export async function justSetOf(personId: string, items: Todo[], event: string, now: number): Promise<Todo[]> {
  const [found, turn] = await Promise.all([lastOf(personId, items, event, now, true), lastTurnAt(personId, event)]);
  return found.filter((x) => isUncalled(x) && (x.repeat === null || x.createdAt >= turn));
}

/** 那以后有没有叫过他：叫过的话，“好的”“做完了”回答的多半是那一声 */
export const calledSince = async (personId: string, since: number, now = Date.now()): Promise<boolean> => calledOf(await openTodos(personId), now).some((x) => (x.calledAt ?? 0) > since);

/** 他上一句是什么时候说的 */
export async function lastTurnAt(personId: string, event: string): Promise<number> {
  const row = await db.queryOne<{ at: number | null }>("SELECT MAX(created_at) AS at FROM assistant_turns WHERE person_id = ? AND role = 'user' AND event_id <> ?", [personId, event]);
  return Number(row?.at ?? 0);
}

/** 用他话里的几个字找。完全包含的优先，其次是大半对得上的；分不出来时都返回，由他选 */
export function searchItems<T extends Item>(items: T[], words: string, /** 只要完全包含的 */ sure = false): T[] {
  const wanted = plain(words);
  if (!wanted) return [];
  if (!/\p{Script=Han}/u.test(words)) return searchWords(items, words, sure);
  const pairs = (s: string) => (s.length < 2 ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  const scored = items.flatMap((item) => {
    const text = plain(item.text ?? '');
    if (!text) return [];
    const mine = pairs(wanted);
    const score = text === wanted ? 3 : text.includes(wanted) || (wanted.includes(text) && (!sure || wanted.length - text.length <= 2)) ? 2 : inOrder(wanted, text) ? 1.5 : mine.filter((p) => text.includes(p)).length / mine.length;
    return score >= (sure ? 1.5 : 0.5) ? [{ item, score }] : [];
  });
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.item);
}

const wordsOf = (text: string): string[] => text.normalize('NFKC').toLowerCase().replace(/['’]s\b/g, '').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? [];
/** 名字里的每个词他都说到了 */
export const sameWords = (name: string | null, said: string): boolean => {
  const mine = wordsOf(said);
  return wordsOf(name ?? '').every((x) => SMALL.includes(x) || mine.includes(x));
};
const SMALL = ['the', 'a', 'an', 'my', 'to', 'it', 'that', 'this', 'he', 'she', 'they', 'i', 'me', 'for', 'of', 'and'];
/** 没有汉字的按整个词找：rent 不是 parent。sure 时每个词都要有 */
function searchWords<T extends Item>(items: T[], words: string, sure: boolean): T[] {
  const wanted = wordsOf(words).filter((x) => !SMALL.includes(x));
  if (!wanted.length) return [];
  const scored = items.map((item) => {
    const mine = wordsOf(item.text ?? '');
    const same = mine.filter((x) => !SMALL.includes(x)).join(' ') === wanted.join(' ');
    return { item, score: same ? 2 : wanted.filter((x) => mine.includes(x)).length / wanted.length };
  });
  const best = Math.max(...scored.map((x) => x.score));
  return best >= (sure ? 1 : 0.5) ? scored.filter((x) => x.score === best).map((x) => x.item) : [];
}

/** “开会”说的是“开项目会” */
function inOrder(words: string, text: string): boolean {
  let at = -1;
  return words.length > 1 && [...words].every((c) => (at = text.indexOf(c, at + 1)) >= 0);
}

/** 没做完的 */
export const openTodos = async (personId: string): Promise<Todo[]> => withCalled(personId, await listItems(personId, 'todo'));

export async function withCalled(personId: string, items: Item[]): Promise<Todo[]> {
  const batches = [...new Set(items.flatMap((x) => x.batch ?? []))];
  const rows = batches.length ? await db.query<{ dedupe_key: string; created_at: number }>(`SELECT dedupe_key, created_at FROM outgoing WHERE source_kind = 'assistant' AND source_id = ? AND dedupe_key IN (${batches.map(() => '?').join(', ')})`, [personId, ...batches]) : [];
  const at = new Map(rows.map((r) => [String(r.dedupe_key), Number(r.created_at)]));
  return items.map((x) => ({ ...x, calledAt: (x.batch && at.get(x.batch)) || null }));
}
