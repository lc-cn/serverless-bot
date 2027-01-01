import { zonedTime } from '@/lib/shared/schedule-time';
import type { Choice } from '../asks';
import { sayClock, sayTime } from '../todo/time';
import { addDays, datesIn, daysBetween, isDay, plain, timesIn, toNumber, weekdayOf, type Found } from './dates';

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
  /** 还没定是哪天时，remind 是照这一天算的；定了以后一起挪 */
  remindFor?: string;
  /** 每周都有的事，这里只设最近一次 */
  weekly?: boolean;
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

/** 多半是几天里挑一天去办的事 */
const PICK_A_DAY = /报到|注册|领取|办理|补办|体检|报名|缴费|check.?in|register|pick up|collect/i;
const ANY_DAY = /任选|任意一天|任一天|选一天|挑一天|哪天都|any day|either day/i;
const WHOLE_EVENT = /参加|培训|会议|开会|考试|活动|attend|conference|training|exam/i;

/** AI 交来的一条，对着原文核对 */
export function checkEntry(raw: Record<string, unknown>, basis: Basis): { entry: Entry; past: boolean } | null {
  const what = typeof raw.what === 'string' ? oneLine(raw.what, MAX_WHAT) : '';
  if (!what) return null;
  let kind: Entry['kind'] = raw.kind === 'at' ? 'at' : 'by';
  const said = typeof raw.day === 'string' && isDay(raw.day) ? raw.day : null;
  const words = typeof raw.words === 'string' ? oneLine(plain(raw.words), 60) : '';
  const today = todayIn(basis.zone, basis.now);

  const source = basis.source === null ? null : squeeze(basis.source);
  const english = !/\p{Script=Han}/u.test(`${basis.source ?? ''}${what}`);
  const all = basis.written.flatMap((base) => datesIn(words, base, english)).filter((f) => source === null || isWritten(squeeze(f.text), source));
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
  // “27日、28日两天报到”：可以哪天去，还是各班各有一天，原文说不准，问他
  const last = all.some((f) => f.joined || f.ends) ? all.at(-1)?.days.at(-1) : undefined;
  if (day && last && last > day && last >= today && ((PICK_A_DAY.test(what) && !WHOLE_EVENT.test(what)) || ANY_DAY.test(`${words} ${what}`))) {
    ask = { words: unique(all.map((f) => f.text)).join('、').slice(0, 60), days: unique([day, last]).filter((d) => d >= today) };
    day = null;
    kind = 'by';
  }
  // “每周三”：先设最近的一次，说清楚
  const weekly = /每个?(?:周|星期|礼拜)([一二三四五六日天])/.exec(words);
  if (!match && weekly) {
    const to = '一二三四五六日'.indexOf(weekly[1].replace('天', '日')) + 1;
    day = addDays(today, (to - weekdayOf(today) + 6) % 7 + 1);
    ask = undefined;
  }
  // 说了过去的一天，又找不到原文依据：多半是看错了，不列成要做的
  if (!match && !weekly && !words && said && said < today) return { entry: { what, kind, day: said, time: null }, past: true };
  // 原文根本没写日期，只是抄了几个不相干的字
  if (ask && !match && !said && !/\d|[一二三四五六七八九十]|前|内|底/.test(words)) ask = undefined;

  const time = checkTime(raw.time, kind, words, basis.source);
  const entry: Entry = { what, kind, day, time, ...(ask ? { ask } : {}), ...(!match && weekly ? { weekly: true } : {}) };
  const remind = typeof raw.remind === 'string' ? raw.remind.trim().replace('T', ' ') : '';
  if (basis.own && /^\d{4}-\d{2}-\d{2} /.test(remind) && isDay(remind.slice(0, 10)) && isTime(remind.slice(11))) Object.assign(entry, { remind, ...(ask && said ? { remindFor: said } : {}) });
  const end = day && endOf(entry, basis.zone);
  return { entry, past: Boolean(end && end <= basis.now) };
}

/** 原文里真有这个日期：“1月6日”不能是“11月6日”里的一截，“5日”不能是“15日”“2月5日”里的 */
function isWritten(words: string, source: string): boolean {
  for (let i = source.indexOf(words); i >= 0; i = source.indexOf(words, i + 1)) {
    const before = source[i - 1] ?? '';
    const after = source[i + words.length] ?? '';
    const cutBefore = /^\d/.test(words) ? /[\d月/]/.test(before) : /^[一二三四五六七八九十]/.test(words) && /[一二三四五六七八九十廿月]/.test(before);
    if (!cutBefore && !(/\d$/.test(words) && /\d/.test(after))) return true;
  }
  return false;
}

/** 上午下午写明的照原文；只写“3点”的，几点对得上就听 AI 的 */
function checkTime(raw: unknown, kind: Entry['kind'], words: string, source: string | null): string | null {
  const said = raw === '24:00' ? '23:59' : isTime(raw) ? raw : null;
  const written = source === null ? null : timesIn(source);
  const here = timesIn(words).filter((t) => !written || written.some((x) => x.time === t.time));
  const known = here.length ? here : said && written ? written.filter((t) => same(t, said)) : [];
  if (!known.length) return source === null ? said : null;
  const match = said && known.find((t) => same(t, said));
  if (match) return match.sure ? match.time : said;
  // 和 AI 说的对不上：原文写明了上午下午的照原文，没写明的不猜
  const clear = known.filter((t) => t.sure);
  return (kind === 'by' ? clear.at(-1) : clear[0])?.time ?? null;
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
  const late = at(addDays(day, -1), '21:30', zone);
  const dawn = at(day, '07:00', zone);
  const before = (minutes: number) => end - minutes * MINUTE;
  const choices =
    kind === 'by'
      ? // 当天要带要交的，晚上才收到就早上出门前叫
        [eve, ...(time && time < '09:00' ? [late] : []), dawn !== null && dawn <= before(30) ? dawn : null, ...(time ? [before(120), before(30)] : [at(day, '12:00', zone), at(day, '18:00', zone), at(day, '21:00', zone)])]
      : time
        ? [...(time >= '09:00' ? [] : [eve, late]), before(60), before(30), before(10)]
        : // 没写几点，当天再叫可能已经开始了
          [eve, late, dawn, at(day, '12:00', zone)];
  return [own, ...choices].find((t) => typeof t === 'number' && t > now + MINUTE && t < end) || null;
}

/** 原文里写明了、列出来的里面没有的以后的日期：可能漏了，提一句 */
export function missedDates(source: string, written: string, entries: Entry[], today: string): string[] {
  const covered = new Set(entries.flatMap((e) => [e.day, ...(e.ask?.days ?? [])]));
  const found = datesIn(source, written).filter((f) => /月|20\d\d|\/|\d\s*[日号號]|[周週]|星期|[礼禮]拜|明|[后後]天|[a-z]{3}/i.test(f.text));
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

/** 存下来的那句话，到点叫他时也是这句 */
export function textOf({ what, day, time, kind }: Entry, today: string, zh: boolean): string {
  if (!day) return what;
  const when = `${sayDay(day, today, zh)}${time ? ` ${sayClock(time, zh)}` : ''}`;
  return zh ? `${what}（${when}${kind === 'by' && time ? '前' : ''}）` : `${what} (${kind === 'by' ? 'by ' : ''}${when})`;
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
        ? zh ? '马上就到，来不及叫你，现在就去办吧' : 'that is very soon, so please do it now'
        : zh ? '没写日期，只记着，不叫你' : 'no date, so I’ll just keep it on your list';
    const weekly = entry.weekly ? (zh ? '（每周都有，先只设这一次）' : ' (every week; this sets only the next one)') : '';
    return [`${mark(i)} ${textOf(entry, today, zh)}${zh ? '，' : '. '}${then}${weekly}`];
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
    const none = clear.every((i) => remindAt(list.entries[i], zone, now) === null);
    if (none) set(zh ? '先记着' : 'Keep on my list', { pick: clear, done });
    else set(zh ? (clear.length > 1 ? '都设好' : '设好') : clear.length > 1 ? 'Set all' : 'Set it', { pick: clear, done });
    if (clear.length > 1) tail.push(zh ? '只要其中几件，就说“只要 1 和 3”。' : 'Want only some? Say “only 1 and 3”.');
  }
  choices.push({ text: zh ? '不用了' : 'No thanks', actions: [{ do: 'n.drop' }] });
  return { text: [head, ...shown, ...tail].join('\n'), choices };
}

// —— 他对着清单说的话 ——

const numbersIn = (text: string, count: number): number[] | null => {
  // 1 到 3
  text = text.replace(/(\d+|[①-⑩])\s*[到至-]\s*(\d+|[①-⑩])/g, (all, a: string, b: string) => {
    const [from, to] = [a, b].map((x) => (CIRCLED.includes(x) ? CIRCLED.indexOf(x) + 1 : Number(x)));
    return to > from && to <= count ? Array.from({ length: to - from + 1 }, (_, i) => from + i).join(' ') : all;
  });
  const found = [...text.matchAll(/[①-⑩]|\d+|[一二三四五六七八九十]+/g)].map(([x]) => (CIRCLED.includes(x) ? CIRCLED.indexOf(x) + 1 : toNumber(x)));
  return found.length && found.every((n) => n >= 1 && n <= count) ? unique(found.map(String)).map((n) => Number(n) - 1) : null;
};
const ONE = '第?\\s*(?:[①-⑩]|\\d{1,2}|[一二三四五六七八九十]{1,2})\\s*[条件个項项]?';
const PICK = `(?:${ONE})(?:\\s*(?:[,，、和跟及&到至-]|and|\\s)\\s*(?:${ONE}))*`;
const END = '[。.!！]?$';
const ONLY = new RegExp(`^(?:只要|就要|只设|就设|设|先设|只留|only|just|set)\\s*(${PICK})\\s*(?:就行|就好|就可以|吧)?${END}`, 'i');
const EXCEPT = new RegExp(`^(?:不要|不设|去掉|除了|没有|without|except|not|skip)\\s*(${PICK})\\s*(?:都要|都设|其他都要|其他都设好?)?${END}`, 'i');
const EXCEPT_AFTER = new RegExp(`^(${PICK})\\s*(?:不要|不用|不设|去掉)了?${END}`);
const BARE = new RegExp(`^(${PICK})\\s*(?:就行|就好|就可以)${END}|^(${ONE}(?:\\s*[,，、和跟及]\\s*${ONE})+)${END}`);
const ALL = /^(?:都要|都设|都设上|全都?要|全部设好?|全设|设吧|都设好吧?|set them all|all of them|yes,? set (?:it|them))[。.!！]?$/i;
const YES = /^(?:好|好的|好呀|好啊|嗯+|可以|行|行吧|是|是的|对|对的|没错|ok|okay|yes|yep|sure)[。.!！]?$/i;
const NO = /^(?:算了|不用|不用了|都不要|都不用|都不要了|不要了|不需要|no|no thanks|nope)[。.!！]?$/i;

/** pick 要设的，drop 不要的，index 和 day 是在问的那件定了哪天；past 是他答了一个过了的日子；none 是都不要 */
export type Answer = { pick: number[]; drop?: number[]; index?: number; day?: string } | { past: string } | { none: true };

/** 只认整句都看得懂的，null 是没在说清单。last：清单是刚说的上一句，这时“好的”“15号”才算在回答它 */
export function readAnswer(text: string, list: NoticeList, done: number[], base: string, last: boolean): Answer | null {
  const said = text.trim();
  const left = list.entries.flatMap((_, i) => (done.includes(i) ? [] : [i]));
  const clear = clearOnes(list).filter((i) => left.includes(i));
  const index = firstQuestion(list, done);
  if (ALL.test(said)) return clear.length ? { pick: clear } : null;
  const only = ONLY.exec(said)?.[1] ?? (last ? (BARE.exec(said)?.slice(1).find(Boolean) ?? null) : null);
  const except = EXCEPT.exec(said)?.[1] ?? EXCEPT_AFTER.exec(said)?.[1];
  const numbers = only ?? except;
  // “1月8日”“12和15号”这些是日期，不是第几件
  if (numbers && (last || /[要设]|only|set|just|not|skip|without|except/i.test(said))) {
    const picked = numbersIn(numbers, list.entries.length);
    if (picked) {
      const drop = left.filter((i) => picked.includes(i) !== Boolean(only));
      const pick = clear.filter((i) => !drop.includes(i));
      return { pick, drop };
    }
  }
  if (!last) return null;
  if (NO.test(said)) return { none: true };
  if (YES.test(said)) {
    const days = index >= 0 ? list.entries[index].ask!.days : [];
    if (index >= 0 && /是|对|没错|yes|yep/i.test(said) && days.length === 1) return { pick: [...clear, index], index, day: days[0] };
    return clear.length && !(index >= 0 && /是|对/.test(said)) ? { pick: clear } : null;
  }
  if (index < 0) return null;
  const answer = plain(said).replace(/^(?:是|就是|应该是|它是|it'?s|it is)\s*/i, '').replace(/[。.!！吧啊呀]+$/, '').trim();
  const [found, ...others] = datesIn(/^\d{1,2}$/.test(answer) ? `${answer}号` : answer, base);
  if (!found || others.length || found.from !== 0 || found.to < answer.length) return null;
  const fits = found.days.filter((d) => list.entries[index].ask!.days.includes(d));
  const days = fits.length === 1 ? fits : found.days.filter((d) => d >= base);
  if (!days.length && found.days.length) return { past: found.days[0] };
  return days.length === 1 ? { pick: [...clear, index], index, day: days[0] } : null;
}

/** 定了是哪天。他要的提醒时间跟着挪 */
export function settle({ what, kind, time, remind, remindFor }: Entry, day: string): Entry {
  return { what, kind, time, day, ...(remind && remindFor ? { remind: `${addDays(day, daysBetween(remindFor, remind.slice(0, 10)))} ${remind.slice(11)}` } : {}) };
}
