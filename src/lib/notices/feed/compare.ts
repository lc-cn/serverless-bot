import { digest, type Found } from './scan';

/** 下一次什么时候看。同一个网址算出来的时间一样，可以一起读一次；不同的网址错开 */
export function nextCheck(source: string, everyMs: number, now: number): number {
  const offset = parseInt(digest(source).slice(0, 8), 16) % everyMs;
  return (Math.floor((now - offset) / everyMs) + 1) * everyMs + offset;
}

/** 记下来的前一半是上次页面上有的，后一半是更早见过的 */
const SPLIT = '|';
export function remember(items: readonly Found[], seen: readonly string[]): string[] {
  const shown = new Set(items.flatMap((x) => x.keys));
  return [...shown, SPLIT, ...seen.filter((x) => x !== SPLIT && !shown.has(x))];
}

/** 网址里的编号越往后越大：新的写在后面 */
function newestLast(items: readonly Found[]): boolean {
  const numbers = items.map((x) => Number(/(\d{1,15})\D*$/.exec(x.url ?? '')?.[1] ?? NaN));
  let up = 0;
  let down = 0;
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i] > numbers[i - 1]) up++;
    if (numbers[i] < numbers[i - 1]) down++;
  }
  return up > down * 2;
}

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** 比上次多了哪些。known：还在的有几条。sorted：按时间从新到旧排好了 */
export function findNew(items: readonly Found[], seen: readonly string[], sorted: boolean, now = Date.now()): { fresh: Found[]; known: number } {
  const before = new Set(seen);
  const isKnown = (x: Found) => x.keys.some((k) => before.has(k));
  const known = items.filter(isKnown).length;
  const fresh = items.filter((x) => !isKnown(x));
  // 一条也不认得，可能是换了编号，很久以前的不算新的
  if (!known) return { fresh: before.size ? fresh.filter((x) => x.at === undefined || x.at > now - WEEK_MS) : fresh, known };
  const last = items.findLastIndex(isKnown);
  const tail = items.slice(last + 1);
  // 删掉一条以后，更早的会从下一页补到最后面，那不是新的。一次删很多条的少见，多了就当成新的
  const shown = new Set(items.flatMap((x) => x.keys));
  const split = seen.indexOf(SPLIT);
  const removed = seen.slice(0, split < 0 ? undefined : split).some((k) => !shown.has(k));
  const older = sorted ? tail.filter((x) => x.at! < items[last].at!) : removed && tail.length <= 2 && known > tail.length && !newestLast(items) ? tail : [];
  return { fresh: fresh.filter((x) => !older.includes(x)), known };
}

/** 网页上的文章几乎全换了，多半是改版，或者认到了别的地方 */
export const looksReplaced = (total: number, known: number) => total >= 2 && known < total * 0.2;
