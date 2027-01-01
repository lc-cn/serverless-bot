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

/** 网址里的编号从大到小写的：新的在前 */
export function newestFirst(items: readonly Found[]): boolean {
  const numbers = items.map((x) => Number(/(\d{1,15})\D*$/.exec(x.url ?? '')?.[1] ?? NaN));
  let up = 0;
  let down = 0;
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i] > numbers[i - 1]) up++;
    if (numbers[i] < numbers[i - 1]) down++;
  }
  return down > up * 2;
}

/**
 * 最后面多出来的，是不是删掉别的以后从下一页补上来的旧文章。分不清时当成新的：多发一条旧的，比一直不发好。
 * 从中间少了的是删掉的。从最前面少了的，可能是删掉了最新的，也可能是新的写在后面、旧的被挤掉。
 */
function isRefill(items: readonly Found[], last: readonly string[], shown: ReadonlySet<string>): boolean {
  const alive = last.map((x) => shown.has(x));
  const first = alive.indexOf(true);
  const gone = alive.slice(first, alive.lastIndexOf(true)).includes(false);
  return newestFirst(items) ? gone || first > 0 : gone;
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
  const page = seen.slice(0, split < 0 ? undefined : split);
  const older = sorted ? tail.filter((x) => x.at! < items[last].at!) : tail.length <= 2 && known > tail.length && isRefill(items, page, shown) ? tail : [];
  return { fresh: fresh.filter((x) => !older.includes(x)), known };
}

/** 网站的钟可能快一点 */
const AHEAD_MS = 5 * 60_000;
/**
 * 第一次看：写了时间，而且是 since 以后发的才算新的。
 * 没写时区的、有写到以后去的，时间都不准，差几个小时就会把旧的当成新的。
 * 有的网站把每条都写成现在的时间，这样的也不能信：主人确认时就有的（sample）也成了新的，或者好几条全是新的。
 */
export function newSince(items: readonly Found[], since: number, sample?: { title: string; url?: string }, now = Date.now()): Found[] {
  if (items.some((x) => x.at !== undefined && (x.vague || x.at > now + AHEAD_MS))) return [];
  const fresh = items.filter((x) => x.at !== undefined && x.at > since);
  const wrong = sample && (fresh.some((x) => x.title === sample.title && (!sample.url || x.url === sample.url)) || (items.length > 1 && fresh.length === items.length));
  return wrong ? [] : fresh;
}

/** 网页上的文章几乎全换了，多半是改版，或者认到了别的地方 */
export const looksReplaced = (total: number, known: number) => total >= 2 && known < total * 0.2;
