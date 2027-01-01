import { digest, type Found } from './scan';

/** 下一次什么时候看。同一个网址算出来的时间一样，可以一起读一次；不同的网址错开 */
export function nextCheck(source: string, everyMs: number, now: number): number {
  const offset = parseInt(digest(source).slice(0, 8), 16) % everyMs;
  return (Math.floor((now - offset) / everyMs) + 1) * everyMs + offset;
}

/** 比上次多了哪些。known：还在的有几条。page：从网页上认出来的 */
export function findNew(items: readonly Found[], seen: readonly string[], { sorted, page }: { sorted: boolean; page: boolean }): { fresh: Found[]; known: number } {
  const before = new Set(seen);
  const isKnown = (x: Found) => x.keys.some((k) => before.has(k));
  const known = items.filter(isKnown).length;
  const last = items.findLastIndex(isKnown);
  // 删掉一条以后，更早的会从下一页补到最后面，那不是新的。一条没少、最后面多出来的，是把新的写在后面的网站
  const isOlder = (x: Found, i: number) => known > 0 && i > last && (sorted ? x.at! < items[last].at! : page && known < before.size);
  return { fresh: items.filter((x, i) => !isKnown(x) && !isOlder(x, i)), known };
}

/** 网页上的文章几乎全换了，多半是改版，或者认到了别的地方 */
export const looksReplaced = (total: number, known: number) => total >= 2 && known < total * 0.2;
