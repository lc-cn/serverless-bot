import { zonedTime } from '@/lib/shared/schedule-time';
import type { Choice } from '../asks';
import { addDays, datesIn, isDay, plain, timesIn, toNumber, weekdayOf, type Found } from './dates';

/**
 * 通知里列出来的待办。AI 只说是什么事、原文怎么写日期；是哪天由这里照原文再算一遍，
 * 对不上、有两种读法、算不出来的都问他。什么时候叫也由这里定。
 */

export type Entry = {
  what: string;
  /** by 那天之前要做好；at 那天去参加 */
  kind: 'by' | 'at';
  /** 空的是原文没写哪天 */
  day: string | null;
  time: string | null;
  /** 要问他才知道是哪天：原文怎么写的，和说得通的几天（空的是算不出来） */
  ask?: { words: string; days: string[] };
  /** 他自己说了什么时候叫，当地的 YYYY-MM-DD HH:mm */
  remind?: string;
};

export type NoticeList = {
  entries: Entry[];
  /** 已经过了的，只提一句 */
  past: string[];
  /** 原文还写到、上面没有的日期 */
  more: string[];
};

export const MAX_ENTRIES = 10;
const MAX_WHAT = 80;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const todayIn = (zone: string, now: number): string => new Date(now).toLocaleDateString('en-CA', { timeZone: zone });
const squeeze = (text: string) => text.replace(/\s+/g, '');
const unique = (days: string[]) => [...new Set(days)];
const isTime = (text: unknown): text is string => typeof text === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
export const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return Array.from(line).length > max ? `${Array.from(line).slice(0, max - 1).join('')}…` : line;
};

export type Basis = {
  /** 过了 plain() 的原文；看图的没有，核对不了有没有抄错 */
  source: string | null;
  /** 原文是哪天写的。说不准时有两个，两种都算一遍 */
  written: string[];
  zone: string;
  now: number;
  /** 他自己说过话，AI 才可以定什么时候叫 */
  own: boolean;
};

/** AI 交来的一条，对着原文核对 */
export function checkEntry(raw: Record<string, unknown>, basis: Basis): { entry: Entry; past: boolean } | null {
  const what = typeof raw.what === 'string' ? oneLine(raw.what, MAX_WHAT) : '';
  if (!what) return null;
  const kind = raw.kind === 'at' ? 'at' : 'by';
  const said = typeof raw.day === 'string' && isDay(raw.day) ? raw.day : null;
  const words = typeof raw.words === 'string' ? oneLine(plain(raw.words), 60) : '';
  const today = todayIn(basis.zone, basis.now);

  const source = basis.source === null ? null : squeeze(basis.source);
  const all = basis.written.flatMap((base) => datesIn(words, base)).filter((f) => source === null || source.includes(squeeze(f.text)));
  // 一段时间：要做完的看最后一天，要参加的看第一天
  const ending = all.filter((f) => f.ends);
  const firsts = all.filter((f, i) => all[i + 1]?.ends && !f.ends);
  const pool = ending.length ? (kind === 'by' ? ending : firsts.length ? firsts : all) : all;
  const match = (said && pool.find((f) => f.days.includes(said))) || (kind === 'by' ? pool.at(-1) : pool[0]);
  const daysOf = (f: Found) => unique(pool.filter((x) => x.text === f.text).flatMap((x) => x.days));
  let readings = match ? daysOf(match) : [];
  // “下周五（1月15日）”：旁边写明了是哪天
  const exact = pool.find((f) => !f.relative && f.days.length === 1 && readings.includes(f.days[0]));
  if (exact) readings = exact.days;
  // 前面说 24 日、后面说 25 日，不是一段时间也不是并列的几天：原文自己矛盾
  const others = match ? pool.filter((f) => !f.relative && !f.joined && f.days.length > 0 && !f.days.some((d) => readings.includes(d))) : [];
  if (match && !match.relative && !match.joined && !ending.length && others.length) readings = unique([...readings, ...others.flatMap(daysOf)]);

  let day: string | null = null;
  let ask: Entry['ask'];
  const ahead = readings.filter((d) => d >= today);
  if (match && !readings.length) ask = { words: match.text, days: [] };
  else if (match) {
    // 早几种读法都过了，就是过了
    const days = ahead.length ? ahead : readings.slice(0, 1);
    const wrong = said && !readings.includes(said) && said >= today ? [said] : [];
    if (days.length + wrong.length === 1) [day] = days;
    else ask = { words: match.text, days: unique([...days, ...wrong]).slice(0, 3) };
  } else if (said || words) ask = { words, days: said && said >= today ? [said] : [] };
  // 说了过去的一天，又找不到原文依据：多半是看错了，不列成要做的
  if (!match && said && said < today) return { entry: { what, kind, day: said, time: null }, past: true };
  // 原文根本没写日期，只是抄了几个不相干的字
  if (ask && !match && !said && !/\d|[一二三四五六七八九十]|前|内|底/.test(words)) ask = undefined;

  const time = checkTime(raw.time, kind, words, basis.source);
  const entry: Entry = { what, kind, day, time, ...(ask ? { ask } : {}) };
  const remind = typeof raw.remind === 'string' ? raw.remind.trim().replace('T', ' ') : '';
  if (basis.own && /^\d{4}-\d{2}-\d{2} /.test(remind) && isDay(remind.slice(0, 10)) && isTime(remind.slice(11))) entry.remind = remind;
  const end = day && endOf(entry, basis.zone);
  return { entry, past: Boolean(end && end <= basis.now) };
}

/** 上午下午写明的照原文；只写“3点”的，几点对得上就听 AI 的 */
function checkTime(raw: unknown, kind: Entry['kind'], words: string, source: string | null): string | null {
  const said = raw === '24:00' ? '23:59' : isTime(raw) ? raw : null;
  const here = timesIn(words);
  const known = here.length ? here : said && source !== null ? timesIn(source).filter((t) => same(t, said)) : [];
  if (!known.length) return source === null ? said : null;
  const match = said && known.find((t) => same(t, said));
  if (match) return match.sure ? match.time : said;
  return (kind === 'by' ? known.at(-1)! : known[0]).time;
}
const same = (t: { time: string; sure: boolean }, said: string): boolean =>
  t.time === said || (!t.sure && t.time.slice(3) === said.slice(3) && Number(t.time.slice(0, 2)) % 12 === Number(said.slice(0, 2)) % 12);

const at = (day: string, time: string, zone: string) => zonedTime(day, time, zone);
/** 过了这个时刻就来不及了 */
const endOf = ({ kind, day, time }: Entry, zone: string): number | null => (day ? at(day, time ?? (kind === 'at' ? '23:00' : '23:59'), zone) : null);

/** 什么时候叫他。没有日期、已经来不及的返回 null */
export function remindAt(entry: Entry, zone: string, now: number): number | null {
  const { kind, day, time } = entry;
  const end = endOf(entry, zone);
  if (!day || end === null) return null;
  const own = entry.remind && at(entry.remind.slice(0, 10), entry.remind.slice(11), zone);
  const eve = at(addDays(day, -1), '20:00', zone);
  const morning = at(day, '09:00', zone);
  const choices =
    kind === 'by'
      ? [eve, morning, ...(time ? [end - 2 * HOUR, end - 30 * MINUTE] : [at(day, '18:00', zone), at(day, '21:00', zone)])]
      : time
        ? [time >= '09:00' ? end - HOUR : eve, end - HOUR, end - 30 * MINUTE, end - 10 * MINUTE]
        : [morning, at(day, '12:00', zone), at(day, '18:00', zone)];
  return [own, ...choices].find((t) => typeof t === 'number' && t > now + MINUTE && t < end) || null;
}

/** 原文里写明了、列出来的里面没有的以后的日期：可能漏了，提一句 */
export function missedDates(source: string, written: string, entries: Entry[], today: string): string[] {
  const covered = new Set(entries.flatMap((e) => [e.day, ...(e.ask?.days ?? [])]));
  const found = datesIn(source, written).filter((f) => /月|20\d\d|\/|\d\s*[日号號]/.test(f.text));
  const has = (f: Found | undefined) => Boolean(f?.days.some((d) => covered.has(d)));
  return [...new Set(found.filter((f, i) => f.days.length && f.days.every((d) => d > today) && !has(f) && !(found[i + 1]?.ends && has(found[i + 1])) && !(f.ends && has(found[i - 1]))).map((f) => oneLine(f.text, 20)))].slice(0, 3);
}

// —— 怎么说 ——

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';
export const mark = (i: number) => CIRCLED[i] ?? `${i + 1}.`;
const WEEK = { zh: '一二三四五六日', en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 1月6日；跨年的带上年份 */
export function sayDay(day: string, today: string, zh: boolean, week = true): string {
  const [y, m, d] = day.split('-').map(Number);
  const year = day.slice(0, 4) === today.slice(0, 4) ? '' : zh ? `${y}年` : ` ${y}`;
  const w = weekdayOf(day) - 1;
  return zh ? `${year}${m}月${d}日${week ? ` 周${WEEK.zh[w]}` : ''}` : `${week ? `${WEEK.en[w]}, ` : ''}${MONTHS[m - 1]} ${d}${year}`;
}

/** 按存好的时间戳反写 */
export function sayTime(time: number, zone: string, now: number, zh: boolean): string {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
  return `${sayDay(todayIn(zone, time), todayIn(zone, now), zh)} ${clock}`;
}

/** 存下来的那句话，到点叫他时也是这句 */
export function textOf({ what, day, time, kind }: Entry, today: string, zh: boolean): string {
  if (!day) return what;
  const when = `${sayDay(day, today, zh)}${time ? ` ${time}` : ''}`;
  return zh ? `${what}（${when}${kind === 'by' ? '前' : ''}）` : `${what} (${kind === 'by' ? 'by ' : ''}${when})`;
}

const needsAnswer = (e: Entry) => e.ask !== undefined;
export const clearOnes = (list: NoticeList): number[] => list.entries.flatMap((e, i) => (needsAnswer(e) ? [] : [i]));
export const firstQuestion = (list: NoticeList, done: number[] = []): number => list.entries.findIndex((e, i) => needsAnswer(e) && !done.includes(i));

function question(entry: Entry, today: string, zh: boolean): string {
  const { words, days } = entry.ask!;
  const quoted = zh ? `写的是“${words}”，` : `it says “${words}”. `;
  const said = days.map((d) => sayDay(d, today, zh));
  if (!days.length) return zh ? `${words ? quoted : ''}是几月几日？` : `${words ? quoted : ''}Which date is that?`;
  if (days.length === 1) return zh ? `${words ? quoted : ''}是 ${said[0]} 吗？` : `${words ? quoted : ''}Is it ${said[0]}?`;
  return zh ? `${words ? quoted : ''}是 ${said.join('，还是 ')}？` : `${words ? quoted : ''}Is it ${said.join(' or ')}?`;
}

/** 列给他看的，和下面的按钮。done 是已经设好的，不再列 */
export function present(list: NoticeList, done: number[], { zone, now, zh, masked }: { zone: string; now: number; zh: boolean; masked?: boolean }): { text: string; choices: Choice[] } {
  const today = todayIn(zone, now);
  const asking = firstQuestion(list, done);
  const clear = clearOnes(list).filter((i) => !done.includes(i));
  const shown = list.entries.flatMap((entry, i) => {
    if (done.includes(i)) return [];
    if (needsAnswer(entry)) return [`${mark(i)} ${entry.what}${zh ? '，' : ': '}${question(entry, today, zh)}`];
    const remind = remindAt(entry, zone, now);
    const then = remind
      ? zh ? `${sayTime(remind, zone, now, zh)} 叫你` : `I’ll remind you ${sayTime(remind, zone, now, zh)}`
      : entry.day
        ? zh ? '快到了，来不及再叫你' : 'too soon to remind you'
        : zh ? '没写日期，只记着，不叫你' : 'no date, so I’ll just keep it on your list';
    return [`${mark(i)} ${textOf(entry, today, zh)}${zh ? '，' : '. '}${then}`];
  });
  const head = done.length ? (zh ? '还要问你：' : 'One more question:') : zh ? `找到 ${list.entries.length} 件：` : `Found ${list.entries.length} thing${list.entries.length > 1 ? 's' : ''}:`;
  const tail = [
    ...(list.past.length && !done.length ? [zh ? `已经过了，没有列：${list.past.join('、')}` : `Already past, not listed: ${list.past.join(', ')}`] : []),
    ...(list.more.length && !done.length ? [zh ? `原文还写到 ${list.more.join('、')}，我没有列，请看看要不要管。` : `The text also mentions ${list.more.join(', ')}, which I did not list. Please check.`] : []),
    ...(masked && !done.length ? [zh ? '里面像证件号、卡号或密码的已经去掉，没有存，也没有发给 AI。' : 'I removed what looked like an ID, card number or password. It was not saved or sent to the AI.'] : []),
  ];
  const choices: Choice[] = [];
  const set = (text: string, extra: object) => choices.push({ text, actions: [{ do: 'n.set', ...extra }] });
  if (asking >= 0) {
    const { days } = list.entries[asking].ask!;
    for (const day of days) set(sayDay(day, today, zh, false), { pick: [...clear, asking], index: asking, day, done });
    if (clear.length) set(zh ? (clear.length <= 3 ? `先设${clear.map(mark).join('')}` : '先设清楚的') : clear.length <= 3 ? `Set ${clear.map(mark).join('')} first` : 'Set the clear ones', { pick: clear, done });
    const others = clear.length ? (zh ? `，选了日期，${clear.map(mark).join('')}也一起设好` : `, and picking a date also sets ${clear.map(mark).join('')}`) : '';
    tail.push(
      days.length
        ? zh ? `${mark(asking)}是哪天，点一下${others}。都不对就直接告诉我，比如“15号”。` : `Tap the right date for ${mark(asking)}${others}. If none fits, just tell me, e.g. “Jan 15”.`
        : zh ? `${mark(asking)}是哪天，直接告诉我，比如“15号”${clear.length ? `，${clear.map(mark).join('')}也一起设好` : ''}。` : `Tell me the date for ${mark(asking)}, e.g. “Jan 15”.`,
    );
  } else {
    set(zh ? (clear.length > 1 ? '都设好' : '设好') : clear.length > 1 ? 'Set all' : 'Set it', { pick: clear, done });
    if (clear.length > 1) tail.push(zh ? '只要其中几件，就说“只要 1 和 3”。' : 'Want only some? Say “only 1 and 3”.');
  }
  choices.push({ text: zh ? '不用了' : 'No thanks', actions: [{ do: 'n.drop' }] });
  return { text: [head, ...shown, ...tail].join('\n'), choices };
}

// —— 他对着清单说的话 ——

const numbersIn = (text: string, count: number): number[] | null => {
  const found = [...text.matchAll(/[①-⑩]|\d+|[一二三四五六七八九十]+/g)].map(([x]) => (CIRCLED.includes(x) ? CIRCLED.indexOf(x) + 1 : toNumber(x)));
  return found.length && found.every((n) => n >= 1 && n <= count) ? unique(found.map(String)).map((n) => Number(n) - 1) : null;
};
const PICK = '(?:第?\\s*(?:[①-⑩]|\\d{1,2}|[一二三四五六七八九十]{1,2})\\s*[条件个項项]?)(?:\\s*(?:[,，、和跟及&]|and|\\s)\\s*第?\\s*(?:[①-⑩]|\\d{1,2}|[一二三四五六七八九十]{1,2})\\s*[条件个項项]?)*';
const ONLY = new RegExp(`^(?:只要|就要|只设|就设|设|先设|只留|only|just|set)\\s*(${PICK})\\s*(?:就行|就好|吧)?[。.!！]?$`, 'i');
const EXCEPT = new RegExp(`^(?:不要|不设|去掉|除了|没有|without|except|not|skip)\\s*(${PICK})\\s*(?:都要|都设|其他都要|其他都设好?)?[。.!！]?$`, 'i');
const ALL = /^(?:都要|都设|都设上|全都?要|全部设好?|全设|设吧|都设好吧|set them all|all of them|yes,? set (?:it|them))[。.!！]?$/i;

/** 只认整句都看得懂的。返回要设哪几件，或者在问的那件是哪天；null 是没在说清单 */
export function readAnswer(text: string, list: NoticeList, done: number[], base: string): { pick: number[]; index?: number; day?: string } | null {
  const said = text.trim();
  const clear = clearOnes(list).filter((i) => !done.includes(i));
  if (ALL.test(said)) return clear.length ? { pick: clear } : null;
  for (const [re, keep] of [[ONLY, true], [EXCEPT, false]] as const) {
    const numbers = re.exec(said)?.[1];
    const picked = numbers ? numbersIn(numbers, list.entries.length) : null;
    if (!picked) continue;
    const pick = clear.filter((i) => picked.includes(i) === keep);
    // 点名要了还没说清日期的，先不当成听懂了
    return pick.length && !(keep && picked.some((i) => !clear.includes(i))) ? { pick } : null;
  }
  const index = firstQuestion(list, done);
  if (index < 0) return null;
  const answer = plain(said).replace(/^(?:是|就是|应该是|它是|it'?s|it is)\s*/i, '').replace(/[。.!！吧啊呀]+$/, '').trim();
  const [found, ...others] = datesIn(answer, base);
  if (!found || others.length || found.days.length === 0 || found.from !== 0 || found.to !== answer.length) return null;
  const { days } = list.entries[index].ask!;
  return { pick: [...clear, index], index, day: found.days.find((d) => days.includes(d)) ?? found.days[0] };
}

