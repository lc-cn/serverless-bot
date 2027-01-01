import type { Entry } from './list';

/**
 * 同一条通知读两遍，合成一份。AI 每次漏的不一样：一遍有、一遍没有的留下，说的日子不一样的问他。
 * 拿不准是不是同一件时两件都列：多一行不要紧，不能少一件。
 */

/** 几乎每件事都有的字，不能拿来认是不是同一件 */
const COMMON = /参加|參加|准备|準備|提交|完成|携带|攜帶|自带|attend|submit|bring|the/gi;
const pairs = (text: string): Set<string> => {
  const chars = Array.from(text.toLowerCase().replace(COMMON, '').replace(/[\p{P}\p{S}\s]/gu, ''));
  return new Set(chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c));
};
/** 短的那句有多少也在长的里面；whole：两句整个有多像。0 到 1 */
function alike(a: string, b: string, whole = false): number {
  const [x, y] = [pairs(a), pairs(b)];
  const same = [...x].filter((p) => y.has(p)).length;
  return same / Math.max(1, whole ? (x.size + y.size) / 2 : Math.min(x.size, y.size));
}
/** “第一次彩排”和“第二次彩排”，form A 和 form B：像，但是两件 */
function numbered(a: string, b: string): boolean {
  const [x, y] = [a, b].map((t) => new Set(t.toLowerCase().match(/(?<![a-z])[a-z](?![a-z])|\d+|[一二三四五六七八九十]+/g) ?? []));
  return x.size > 0 && y.size > 0 && ![...x].every((n) => y.has(n)) && ![...y].every((n) => x.has(n));
}
const daysOf = (e: Entry) => (e.day ? [e.day] : (e.ask?.days ?? []));
const meet = (a: Entry, b: Entry) => daysOf(a).some((d) => daysOf(b).includes(d));

/** 有多像同一件，0 是两件 */
function match(a: Entry, b: Entry): number {
  if (numbered(a.what, b.what)) return 0;
  if (meet(a, b)) {
    const score = alike(a.what, b.what);
    return score >= 0.3 ? 1 + score : 0;
  }
  // 有一遍没认出是哪天；或者都认出来了但不一样，这时要几乎一字不差
  const open = !daysOf(a).length || !daysOf(b).length;
  const score = alike(a.what, b.what, !open);
  return score >= (open ? 0.5 : 0.8) ? score : 0;
}

/** 两遍说的是同一件：留哪个，要不要问 */
function settleOn(a: Entry, b: Entry): Entry {
  const [long, short] = a.what.length >= b.what.length ? [a, b] : [b, a];
  const dated = [long, short].find((e) => e.day) ?? [long, short].find((e) => e.ask) ?? long;
  const times = [a.time, b.time].filter((t): t is string => t !== null).sort();
  const reminding = [long, short].find((e) => e.remind);
  const merged: Entry = { what: long.what, kind: dated.kind, day: dated.day, time: times[0] ?? null, ...(dated.weekly ? { weekly: true } : {}) };
  const asked = a.ask ?? b.ask;
  if (asked || (a.day && b.day && a.day !== b.day)) {
    merged.day = null;
    merged.ask = { words: asked?.words ?? '', days: [...new Set([...daysOf(a), ...daysOf(b)])].sort().slice(0, 3) };
  }
  if (reminding) {
    merged.remind = reminding.remind;
    const from = reminding.remindFor ?? (merged.ask ? reminding.day : null);
    if (from) merged.remindFor = from;
  }
  return merged;
}

export function joinEntries(one: Entry[], two: Entry[]): Entry[] {
  const [base, other] = two.length > one.length ? [two, one] : [one, two];
  const scored = other.flatMap((e, j) => base.map((b, i) => ({ i, j, score: match(b, e) }))).filter((s) => s.score > 0);
  const out = [...base];
  const taken = new Set<number>();
  const paired = new Set<number>();
  for (const { i, j } of scored.sort((x, y) => y.score - x.score)) {
    if (taken.has(i) || paired.has(j)) continue;
    taken.add(i);
    paired.add(j);
    out[i] = settleOn(base[i], other[j]);
  }
  // 剩下的是另一遍没列的。同一天、说法也差不多的，只是拆得细，不重复列
  return [...out, ...other.filter((e, j) => !paired.has(j) && !base.some((b) => meet(b, e) && !numbered(b.what, e.what) && alike(b.what, e.what) >= 0.6))];
}
