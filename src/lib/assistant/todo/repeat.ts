import type { Timing } from '../items';
import { addDays, atLocal, daysBetween, isDate, lastDayOf, localOf, makeDate, monthName, sayClock, sayDate, TIME, weekdayName, weekdayOf } from './time';

/** 怎么重复。明文存，里面只有时间，没有内容。每月几号另外存在 anchor_day */

export type Repeat = {
  unit: 'day' | 'week' | 'month' | 'year';
  /** 每几天、几周、几个月、几年 */
  every: number;
  /** 每周的哪几天，0 是周日 */
  weekdays?: number[];
  /** HH:mm，他当地的 */
  time: string;
  /** 从哪天算起，“每两周”靠它知道是哪一周；每年的看它的月和日 */
  from: string;
  /** 最后一天，那天还算 */
  until?: string;
};
export type Repeating = { repeat: Repeat; /** 每月几号，31 是当月最后一天 */ anchorDay: number | null };

export const MAX_EVERY = 99;

const int = (x: unknown, min: number, max: number) => Number.isInteger(x) && Number(x) >= min && Number(x) <= max;

/** 库里存的、页面和 AI 交来的都从这里过；不对返回 null */
export function toRepeat(x: unknown): Repeat | null {
  if (!x || typeof x !== 'object') return null;
  const { unit, every, weekdays, time, from, until } = x as Record<string, unknown>;
  if (!['day', 'week', 'month', 'year'].includes(String(unit)) || !int(every, 1, MAX_EVERY)) return null;
  if (typeof time !== 'string' || !TIME.test(time) || typeof from !== 'string' || !isDate(from)) return null;
  if (until != null && (typeof until !== 'string' || !isDate(until))) return null;
  const days = unit === 'week' ? [...new Set(Array.isArray(weekdays) ? weekdays : [])].sort() : [];
  if (unit === 'week' && (!days.length || !days.every((d) => int(d, 0, 6)))) return null;
  return { unit: unit as Repeat['unit'], every: Number(every), time, from, ...(days.length ? { weekdays: days as number[] } : {}), ...(until ? { until: until as string } : {}) };
}

export const repeatOf = (item: { repeat: unknown; anchorDay: number | null }): Repeating | null => {
  const repeat = toRepeat(item.repeat);
  return repeat && { repeat, anchorDay: item.anchorDay };
};

/** 某天是不是这个重复里的一天 */
function matches({ repeat, anchorDay }: Repeating, date: string): boolean {
  const { unit, every, weekdays = [], from } = repeat;
  const [year, month, day] = date.split('-').map(Number);
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const on = (wanted: number) => day === Math.min(wanted, lastDayOf(year, month));
  switch (unit) {
    case 'day':
      return daysBetween(from, date) % every === 0;
    case 'week': {
      // 一周从周一开始
      const monday = (d: string) => addDays(d, -((weekdayOf(d) + 6) % 7));
      return weekdays.includes(weekdayOf(date)) && (daysBetween(monday(from), monday(date)) / 7) % every === 0;
    }
    case 'month':
      return on(anchorDay ?? fromDay) && ((year - fromYear) * 12 + month - fromMonth) % every === 0;
    case 'year':
      return month === fromMonth && on(fromDay) && (year - fromYear) % every === 0;
  }
}

/** after 以后的下一次，不含 after。到头了返回 null */
export function nextOf(r: Repeating, zone: string, after: number): number | null {
  const { repeat } = r;
  const start = addDays(localOf(after, zone).date, -1);
  let date = start < repeat.from ? repeat.from : start;
  // 一天天往后找。每隔很多年的也要找得到，所以隔得远时按月跳
  const far = repeat.unit === 'month' || repeat.unit === 'year';
  const last = addDays(date, far ? 366 * (repeat.unit === 'year' ? repeat.every + 1 : Math.ceil(repeat.every / 12) + 1) : 7 * (repeat.every + 1));
  for (; date <= last; date = addDays(date, 1)) {
    if (repeat.until && date > repeat.until) return null;
    if (!matches(r, date)) continue;
    const at = atLocal(date, repeat.time, zone);
    if (at !== null && at > after) return at;
  }
  return null;
}

/** 从 after 以后的第一次排起。一次都没有返回 null */
export function startOf(r: Repeating, zone: string, after: number): (Timing & { remindAt: number }) | null {
  const first = nextOf(r, zone, after);
  return first === null ? null : { repeat: r.repeat, anchorDay: r.anchorDay, occurrenceAt: first, remindAt: first, nextAt: nextOf(r, zone, first), nagCount: 0 };
}

/** 每两周的周三 下午3:00，到6月30日 周三为止 */
export function sayRepeat({ repeat, anchorDay }: Repeating, today: string, zh: boolean): string {
  const { unit, every, weekdays = [], time, from, until } = repeat;
  const [, month, day] = from.split('-').map(Number);
  const n = anchorDay ?? day;
  const workdays = weekdays.join() === '1,2,3,4,5';
  // 说的时候周日放最后
  const order = [...weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (zh) {
    const count = every === 1 ? '' : every === 2 ? '两' : String(every);
    const names = order.map((d, i) => (i ? weekdayName(d, true).slice(1) : weekdayName(d, true))).join('、');
    const what = {
      day: `每${count}天`,
      week: workdays ? (every === 1 ? '每个工作日' : `每${count}周的工作日`) : every === 1 ? `每${names}` : `每${count}周的${names}`,
      month: `每${count ? `${count}个` : ''}月${n === 31 ? '最后一天' : `${n}号`}`,
      year: `每${count}年${month}月${day}日`,
    }[unit];
    return `${what}${sayClock(time, true)}${until ? `，到${sayDate(until, today, true)}为止` : ''}`;
  }
  const per = (word: string) => (every === 1 ? `every ${word}` : `every ${every} ${word}s`);
  const what = {
    day: per('day'),
    week: every === 1 ? (workdays ? 'every weekday' : `every ${order.map((d) => weekdayName(d, false)).join(', ')}`) : `${per('week')} on ${workdays ? 'weekdays' : order.map((d) => weekdayName(d, false)).join(', ')}`,
    month: `${per('month')} on ${n === 31 ? 'the last day' : `day ${n}`}`,
    year: `${per('year')} on ${monthName(month)} ${day}`,
  }[unit];
  return `${what} at ${sayClock(time, false)}${until ? ` until ${sayDate(until, today, false)}` : ''}`;
}

export const makeMonthly = (year: number, month: number, day: number) => makeDate(year, month, Math.min(day, lastDayOf(year, month)));
