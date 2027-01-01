import type { When } from './timing';
import { addDays, daysBetween, isDate, lastDayOf, localOf, makeDate, makeTime, weekdayOf } from './time';

/** 认中文里常见的时间说法。只管开头这一段，认到哪里由 length 说；认不准的一律返回 null，交给 AI */

/** 说出来的时间。拿不准上午下午、今天明天的，会有几个可能 */
export type Said = { length: number; /** 每种可能；一个就是说清楚了 */ options: When[]; /** 只说了“下午”这样的一段，没说几点 */ part?: Part; /** 说了哪一天，或怎么重复 */ dated: boolean; /** 说了几点 */ timed: boolean; /** 几分钟后、几天后 */ relative: boolean; /** 没分上午下午的几点 */ vague?: { hour: number; minute: number } };
type Part = 'am' | 'noon' | 'pm' | 'night';

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const N = '(?:\\d{1,4}|[零〇一二两三四五六七八九十]{1,4})';

/** 十五、二十、三十一、05 */
export function toNumber(said: string): number | null {
  if (/^\d+$/.test(said)) return Number(said);
  const m = /^([一二两三四五六七八九])?(十)?([零〇]?[一二两三四五六七八九]|[零〇])?$/.exec(said);
  if (!m || !said) return null;
  const [, tens, ten, ones] = m;
  const one = ones ? DIGITS[ones.slice(-1)] : 0;
  if (ten) return (tens ? DIGITS[tens] : 1) * 10 + one;
  return tens && ones ? null : tens ? DIGITS[tens] : one;
}

/** 时间后面跟着这些，说的就不是这个时刻：三点前、三点左右、早上和晚上、每周三次 */
const BLUR = /^\s*(?:前|后|左右|之|以|到|至|和|跟|或|、|[-—~]|多|来钟|次|个|遍|回)/;

const WEEK = '(?:周|星期|礼拜)';
const RE = {
  relative: new RegExp(`^(再?过|再等)?\\s*(?:(半)个?(?:小时|钟头)|(${N})\\s*个半(?:小时|钟头)|(${N})\\s*个?(?:小时|钟头)(?:(${N})\\s*分钟?)?|(${N})\\s*分钟|(一刻钟)|(${N})\\s*天)\\s*(后|以后|之后)?`),
  day: /^(今天|今日|今儿|明天|明日|明儿|大后天|后天|今(?=[早晚](?![点饭餐]))|明(?=[早晚](?![点饭餐])))/,
  weekday: new RegExp(`^(这个?|本|下下个?|下个?)?${WEEK}([一二三四五六日天])(?![一二三四五六日天到至—~-])`),
  monthDay: new RegExp(`^(?:(20\\d{2})\\s*年\\s*)?(${N})\\s*月\\s*(${N})\\s*[号日](?![楼线门院店机])`),
  /** 一周后、两个月后 */
  farther: new RegExp(`^(?:再?过)?(${N})(?:个?(周|星期|礼拜)|个(月))(?:后|以后|之后)`),
  nextMonth: new RegExp(`^(下个?月|这个?月|本月)的?(?:(${N})\\s*[号日](?![楼线门院店机])|(月?底|最后一天))`),
  monthEnd: /^月底/,
  dayOfMonth: new RegExp(`^(${N})\\s*[号日](?![楼线门院店机])`),
  daily: new RegExp(`^(?:每(?:隔)?(${N})天|每天|每日|天天|每(?=[早晚](?![点饭餐])))`),
  workdays: /^(?:(?:每个?)?工作日|每?(?:周|星期|礼拜)一(?:到|至|[-—~])(?:周|星期|礼拜)?五)/,
  weekly: new RegExp(`^每(?:隔)?(${N})?个?${WEEK}的?${WEEK}?([一二三四五六日天](?:[、和跟,，]?${WEEK}?[一二三四五六日天])*)(?![次个遍回])`),
  monthly: new RegExp(`^每(?:隔)?(${N})?个?月的?(?:(${N})\\s*[号日]|(最后一天|月底))(?![楼线门院店机])|^每月底`),
  yearly: new RegExp(`^每年的?(${N})\\s*月\\s*(${N})\\s*[号日]`),
  part: /^(凌晨|清晨|一大早|大清早|一早|早上|早晨|上午|早(?![点饭餐起睡退到])|中午|下午|午后|傍晚|晚上|晚(?![点饭餐起睡退到会自]))/,
  clock: new RegExp(`^(?:(\\d{1,2})[:：](\\d{2})(?!\\d)|(${N})\\s*[点时](?:钟|整|(半)|(一刻|三刻)|过?(${N})分|((?:[零〇][一二三四五六七八九]|[二三四五]?十[一二三四五六七八九]?|[二三四五]十|\\d{2})(?![\\d个人块元件本号天年月点])))?)`),
};

const DAYS: Record<string, number> = { 今天: 0, 今日: 0, 今儿: 0, 今: 0, 明天: 1, 明日: 1, 明儿: 1, 明: 1, 后天: 2, 大后天: 3 };
const weekdayAt = (c: string) => '日一二三四五六'.indexOf(c === '天' ? '日' : c);

/** 只说了一段、没说几点的 */
const PART_TIME: Record<Part, string> = { am: '09:00', noon: '12:00', pm: '15:00', night: '20:00' };
const PARTS: Record<string, Part> = { 早上: 'am', 早晨: 'am', 清晨: 'am', 一大早: 'am', 大清早: 'am', 一早: 'am', 上午: 'am', 早: 'am', 中午: 'noon', 下午: 'pm', 午后: 'pm', 傍晚: 'night', 晚上: 'night', 晚: 'night' };

/** 换成 24 小时；24 是第二天零点。说不通的返回 null */
function hourOf(hour: number, part: string | undefined): number | null {
  const afternoon = (from: number, to: number) => (hour >= from && hour <= to ? hour + 12 : hour > 12 && hour < 24 ? hour : null);
  switch (part) {
    case undefined:
      return hour;
    case '凌晨':
      return hour >= 1 && hour <= 6 ? hour : null;
    case '早上': case '早晨': case '清晨': case '一大早': case '大清早': case '一早': case '早':
      return hour >= 4 && hour <= 11 ? hour : null;
    case '上午':
      return hour >= 6 && hour <= 12 ? hour : null;
    case '中午':
      return hour >= 11 && hour <= 13 ? hour : hour === 1 || hour === 2 ? hour + 12 : null;
    case '下午': case '午后':
      return hour === 12 ? 12 : afternoon(1, 8);
    case '傍晚':
      return afternoon(4, 8);
    default:
      // 晚上一点说的是哪天的凌晨，说不准
      return hour === 12 ? 24 : afternoon(5, 11);
  }
}

export function readWhen(text: string, zone: string, now: number, /** 几点是 24 小时的，不用再猜上午下午 */ exact = false): Said | null {
  let at = 0;
  const take = (re: RegExp) => {
    const m = re.exec(text.slice(at));
    if (m) at += m[0].length;
    return m;
  };
  const skip = () => void take(/^[\s的]*/);
  const { date: today, time: clockNow } = localOf(now, zone);

  let days: string[] | null = null;
  let repeat: When['repeat'];
  let from: string | undefined;

  const rel = RE.relative.exec(text);
  // “十分钟叫我”也是十分钟以后
  if (rel && (rel[1] || rel[9] || /^\s*(?:提醒|叫|喊)/.test(text.slice(rel[0].length)))) {
    const [, , half, andHalf, hours, more, minutes, quarter, ahead] = rel;
    const n = (x: string | undefined) => (x === undefined ? 0 : (toNumber(x) ?? NaN));
    at = rel[0].length;
    if (!ahead) {
      const total = half ? 30 : andHalf ? n(andHalf) * 60 + 30 : quarter ? 15 : n(hours) * 60 + n(more) + n(minutes);
      return total > 0 ? { length: at, options: [{ inMinutes: total }], dated: true, timed: true, relative: true } : null;
    }
    if (!(n(ahead) > 0)) return null;
    days = [addDays(today, n(ahead))];
    skip();
  }

  if (!days) {
    let m: RegExpExecArray | null;
    if ((m = take(RE.day))) {
      const ahead = DAYS[m[1]];
      // 半夜说的“明天”，可能是睡醒以后
      days = ahead && clockNow < '05:00' ? [addDays(today, ahead - 1), addDays(today, ahead)] : [addDays(today, ahead)];
    } else if ((m = take(RE.weekday))) {
      const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
      const day = addDays(monday, (weekdayAt(m[2]) + 6) % 7);
      const ahead = m[1]?.startsWith('下下') ? 14 : m[1]?.startsWith('下') ? 7 : 0;
      if (ahead) days = [addDays(day, ahead)];
      else if (m[1]) days = [day];
      else days = day > today ? [day] : day < today ? [addDays(day, 7)] : [day, addDays(day, 7)];
    } else if ((m = take(RE.farther))) {
      const n = toNumber(m[1]);
      if (!n || n > 99) return null;
      const [year, month, day] = today.split('-').map(Number);
      days = [m[2] ? addDays(today, n * 7) : monthAhead(year, month + n, day)];
    } else if ((m = take(RE.nextMonth) ?? take(RE.monthEnd))) {
      const [year, month] = today.split('-').map(Number);
      const day = m[2] ? toNumber(m[2]) : 31;
      if (!day) return null;
      const target = month + (m[1]?.startsWith('下') ? 1 : 0);
      days = [m[2] ? makeDate(target > 12 ? year + 1 : year, ((target - 1) % 12) + 1, day) : monthAhead(year, target, 31)];
    } else if ((m = take(RE.monthDay))) {
      const [month, day] = [toNumber(m[2]), toNumber(m[3])];
      if (!month || !day || month > 12) return null;
      const year = Number(m[1] ?? today.slice(0, 4));
      const date = makeDate(year, month, day);
      // 刚过去没多久的多半是说错了；早就过去的是说明年
      days = [!m[1] && date < today && daysBetween(date, today) > 180 ? makeDate(year + 1, month, day) : date];
    } else if ((m = take(RE.dayOfMonth))) {
      const day = toNumber(m[1]);
      if (!day) return null;
      const [year, month] = today.split('-').map(Number);
      days = [day >= Number(today.slice(8)) ? makeDate(year, month, day) : month === 12 ? makeDate(year + 1, 1, day) : makeDate(year, month + 1, day)];
    } else if ((m = take(RE.daily))) {
      repeat = { unit: 'day', every: m[1] ? (toNumber(m[1]) ?? 0) : 1 };
      // 隔一天和每一天、隔两天和每两天，各人说法不同
      if (m[0].includes('隔')) return null;
    } else if (take(RE.workdays)) {
      repeat = { unit: 'week', weekdays: [1, 2, 3, 4, 5] };
    } else if ((m = take(RE.weekly))) {
      if (m[0].includes('隔')) return null;
      // “每周一到周五”“每周三三次”
      if (/^\s*(?:到|至|[-—~])/.test(text.slice(at))) return null;
      repeat = { unit: 'week', every: m[1] ? (toNumber(m[1]) ?? 0) : 1, weekdays: [...m[2].replace(/[周星期礼拜、和跟,，]/g, '')].map(weekdayAt) };
    } else if ((m = take(RE.monthly))) {
      if (m[0].includes('隔')) return null;
      repeat = { unit: 'month', every: m[1] ? (toNumber(m[1]) ?? 0) : 1, monthDay: m[3] || !m[2] ? 31 : (toNumber(m[2]) ?? 0) };
    } else if ((m = take(RE.yearly))) {
      const [month, day] = [toNumber(m[1]), toNumber(m[2])];
      const year = Number(today.slice(0, 4));
      if (!month || !day || month > 12) return null;
      from = [0, 1, 2, 3, 4].map((n) => makeDate(year + n, month, day)).find(isDate);
      if (!from) return null;
      repeat = { unit: 'year' };
    }
    if (days && !days.every(isDate)) return null;
    skip();
  }

  const part = take(RE.part)?.[1];
  skip();
  const clock = take(RE.clock);
  const dated = Boolean(days || repeat);
  const base = (date?: string): When => ({ ...(repeat ? { repeat } : {}), ...(from ? { date: from } : date ? { date } : {}) });
  const all = (days ?? [undefined]) as (string | undefined)[];

  if (!clock) {
    if (!dated && !part) return null;
    if (part === '凌晨' || BLUR.test(text.slice(at))) return null;
    const kind = part ? PARTS[part] : undefined;
    const time = part === '傍晚' ? '18:00' : /一早|大早|清早/.test(part ?? '') ? '08:00' : kind && PART_TIME[kind];
    return { length: trimmed(text, at), options: stillAhead(all.map((d) => ({ ...base(d), ...(time ? { time } : {}) })), today, clockNow), part: kind, dated, timed: false, relative: false };
  }

  const [, h1, m1, h2, half, quarter, mins, bare] = clock;
  const hour = toNumber(h1 ?? h2);
  const minute = m1 ? Number(m1) : half ? 30 : quarter ? (quarter === '一刻' ? 15 : 45) : (mins ?? bare) ? toNumber(mins ?? bare) : 0;
  if (hour === null || minute === null || hour > 24 || minute > 59) return null;
  const on = (h: number, date: string | undefined): When | null => {
    if (h < 24) return { ...base(date), time: makeTime(h, minute) };
    // 晚上十二点是第二天零点。每周几、每月几号的说不准是哪天
    if (repeat) return repeat.unit === 'day' && repeat.every === 1 ? { ...base(date), time: makeTime(0, minute) } : null;
    return { date: addDays(date ?? today, 1), time: makeTime(0, minute) };
  };
  const made = (hours: number[]) => {
    const list = all.flatMap((d) => hours.map((h) => on(h, d)));
    return list.some((x) => !x) ? null : stillAhead(list as When[], today, clockNow);
  };
  const result = (options: When[] | null, vague = false): Said | null => options && { length: trimmed(text, at), options, dated, timed: true, relative: false, ...(vague ? { vague: { hour, minute } } : {}) };

  if (BLUR.test(text.slice(at))) return null;
  const literal = exact || part !== undefined || hour === 0 || hour > 12 || /^0\d/.test(h1 ?? h2);
  if (literal) {
    const h = hourOf(hour, part);
    return h === null ? null : result(made([h]));
  }
  // 过了中午说的十二点，可能是半夜
  if (hour === 12) return result(!dated && clockNow >= '12:00' ? made([24, 12]) : made([12]), true);
  if (dated) {
    const options = made([hour, hour + 12])!;
    const early = (o: When) => Number(o.time!.slice(0, 2)) === hour;
    // 八点到十一点照字面当早上；一点到七点两种都常见，问
    return result(hour >= 8 && options.some(early) ? options.filter(early) : options, true);
  }
  // 只说了几点：最近的那个
  const now24 = clockNow;
  const [am, pm] = [makeTime(hour, minute), makeTime(hour + 12, minute)];
  const next = now24 < am ? am : now24 < pm ? pm : am;
  return result(next >= '06:00' ? [{ time: next }] : [{ time: am }, { time: pm }], true);
}

/** 几种可能里去掉已经过了的；都过了就留着，由后面说“已经过了” */
function stillAhead(options: When[], today: string, clock: string): When[] {
  const ahead = options.filter((o) => o.repeat || !o.date || o.date > today || (o.date === today && (o.time ?? '09:00') > clock));
  return ahead.length ? ahead : options.slice(0, 1);
}

const monthAhead = (year: number, month: number, day: number) => {
  const [y, m] = [year + Math.floor((month - 1) / 12), ((month - 1) % 12) + 1];
  return makeDate(y, m, Math.min(day, lastDayOf(y, m)));
};

/** 半小时、十分钟、一天：多长时间，整段都是才认 */
export function readSpan(text: string): number | null {
  const weeks = new RegExp(`^(${N})(?:个?星期|个?礼拜|周)$`).exec(text);
  if (weeks) return (toNumber(weeks[1]) ?? 0) * 7 * 1440 || null;
  const m = RE.relative.exec(text);
  if (!m || m[0].length !== text.length || m[1] || m[9]) return null;
  const [, , half, andHalf, hours, more, minutes, quarter, days] = m;
  const n = (x: string | undefined) => (x === undefined ? 0 : (toNumber(x) ?? NaN));
  const total = half ? 30 : andHalf ? n(andHalf) * 60 + 30 : quarter ? 15 : n(hours) * 60 + n(more) + n(minutes) + n(days) * 1440;
  return total > 0 ? total : null;
}

/** 睡觉、起床这些，没说早晚也知道是哪头 */
export const hintPart = (text: string): string =>
  /(?:起床|叫醒|早饭|早餐|晨跑|早读)/.test(text)
    ? text.replace(/(?<![上午晚夜早晨二十\d])(?=(?:十一?|[四五六七八九4-9]|1[01])\s*[点:])/, '早上')
    : /(?<!午)(?:睡觉|上床|睡了)/.test(text)
      ? text.replace(/(?<![上午晚夜早晨二十\d])(?=(?:十[一二]?|[八九89]|1[0-2])\s*[点:])/, '晚上')
      : text;

/** 后面没有跟着时间时，“的”留给后面的话 */
const trimmed = (text: string, at: number) => text.slice(0, at).replace(/[\s的]+$/, '').length;
