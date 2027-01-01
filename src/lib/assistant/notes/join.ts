import { toNumber } from './dates';
import type { Entry } from './list';
import { simplified } from './simplified';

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
const NUMBER = '\\d+|[一二三四五六七八九十]+';
const DAY = new RegExp(`(?:(${NUMBER})月)?(?:(${NUMBER})[-~—到至])?(${NUMBER})(?:[日號]|号(?=$|[^\\p{L}\\d]|上午|下午|中午|晚|早|前|到|去))`, 'gu');
const CLOCK = new RegExp(`(\\d{1,2})[:：](\\d{2})|(${NUMBER})[点點](半|(?:${NUMBER})分?)?`, 'g');
const numbersIn = (text: string) =>
  (text.toLowerCase().match(/(?<![a-z])[a-z](?![a-z])|\d+|[一二三四五六七八九十]+(?=\s*(?:次|场|場|批|轮|輪|班|期|节|節|组|組|号|號|[点點]|分|日|天))/g) ?? []).map((n) => (/^[一-龥]/.test(n) ? String(toNumber(n)) : n));

/** 标题里的数：which 用来分辨是哪一件；when 是写着的日子和钟点，正是这件事自己的记成 own，不算进 which */
function numbersOf(e: Entry, sameDay: boolean, sameTime: boolean) {
  const days = sameDay ? daysOf(e).map((d) => [Number(d.slice(5, 7)), Number(d.slice(8))]) : [];
  const [hour, minute] = (sameTime && e.time ? e.time : '').split(':').map(Number);
  const when = new Set<string>();
  const keep = (word: string, own: boolean) => {
    for (const n of own ? ['own'] : numbersIn(word)) when.add(n);
    return own ? ' ' : word;
  };
  const rest = e.what
    .replace(/(?<=\d),(?=\d{3})/g, '')
    .replace(/(\d+)[万萬]/g, (_, n: string) => `${n}0000`)
    .replace(DAY, (word, m: string | undefined, from: string | undefined, to: string) =>
      keep(word, [from, to].every((d) => d === undefined || days.some(([month, day]) => day === toNumber(d) && (!m || month === toNumber(m))))))
    .replace(CLOCK, (word, h: string | undefined, min: string, n: string, past?: string) => {
      const [x, y] = h ? [Number(h), Number(min)] : [toNumber(n), past === '半' ? 30 : past ? toNumber(past.replace('分', '')) : 0];
      return keep(word, y === minute && (x === hour || x + 12 === hour));
    });
  return { which: new Set(numbersIn(rest)), when };
}
/** “第一次彩排”和“第二次彩排”，form A 和 form B：像，但是两件。两件事同一天、同一刻时，标题里的日子和钟点不算 */
function numbered(a: Entry, b: Entry): boolean {
  const [x, y] = [a, b].map((e) => numbersOf(e, meet(a, b) && (a.time === b.time || !a.time || !b.time), a.time === b.time));
  const differ = (p: Set<string>, q: Set<string>) => p.size > 0 && q.size > 0 && ![...p].every((n) => q.has(n)) && ![...q].every((n) => p.has(n));
  return differ(x.which, y.which) || differ(x.when, y.when) || differ(new Set([...x.which, ...x.when]), new Set([...y.which, ...y.when]));
}
const daysOf = (e: Entry) => (e.day ? [e.day] : (e.ask?.days ?? []));
const meet = (a: Entry, b: Entry) => daysOf(a).some((d) => daysOf(b).includes(d));

/** 有多像同一件，0 是两件 */
function match(a: Entry, b: Entry, plain: (text: string) => string): number {
  if (numbered(a, b)) return 0;
  const [x, y] = [plain(a.what), plain(b.what)];
  if (meet(a, b)) {
    const score = alike(x, y);
    return score >= 0.3 ? 1 + score : 0;
  }
  // 有一遍没认出是哪天；或者都认出来了但不一样，这时要几乎一字不差
  const open = !daysOf(a).length || !daysOf(b).length;
  const score = alike(x, y, !open);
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
  // 一遍繁体一遍简体的当同样的字看。件数不一样时不这样：一条可能顶了那边的两条，合起来会少半句
  const plain = base.length === other.length ? simplified : (text: string) => text;
  const scored = other.flatMap((e, j) => base.map((b, i) => ({ i, j, score: match(b, e, plain) }))).filter((s) => s.score > 0);
  // 一遍用中文、一遍用英文写的，字对不上：同一天同一刻各只有一件，就是同一件。没写钟点的，还要整遍都是另一种文字、件数也一样
  const together = (a: Entry, b: Entry) => a.time === b.time && meet(a, b);
  const alone = (list: Entry[], e: Entry) => list.filter((x) => together(x, e)).length === 1;
  const chinese = (e: Entry) => /\p{Script=Han}/u.test(e.what);
  const translated = base.length === other.length && [[base, other], [other, base]].some(([zh, en]) => zh.every(chinese) && !en.some(chinese));
  for (const [j, e] of other.entries())
    for (const [i, b] of base.entries())
      if ((e.time || translated) && together(b, e) && chinese(b) !== chinese(e) && !numbered(b, e) && alone(base, b) && alone(other, e)) scored.push({ i, j, score: 0.9 });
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
  return [...out, ...other.filter((e, j) => !paired.has(j) && !base.some((b) => meet(b, e) && !numbered(b, e) && alike(plain(b.what), plain(e.what)) >= 0.6))];
}
