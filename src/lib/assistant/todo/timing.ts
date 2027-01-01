import type { Change, Item, Timing } from '../items';
import type { Person } from '../people';
import { nextOf, repeatOf, startOf, toRepeat, type Repeat, type Repeating } from './repeat';
import { addDays, atLocal, DEFAULT_TIME, eveOf, HOUR, isDate, localOf, MINUTE, TIME, weekdayOf } from './time';

/** 一条提醒的几个时间怎么算。occurrenceAt 是这一次原定的时间，remindAt 是下一回叫的时间，nextAt 是下一次重复 */

/** 什么时候叫。规则、AI 和网页都填成这样，再由程序换成时间戳 */
export type When = {
  /** YYYY-MM-DD。有重复时是从哪天开始 */
  date?: string;
  /** HH:mm */
  time?: string;
  /** 只知道哪天截止：前一天晚上叫 */
  deadline?: string;
  inMinutes?: number;
  repeat?: { unit: Repeat['unit']; every?: number; weekdays?: number[]; /** 每月几号，31 是最后一天 */ monthDay?: number; until?: string };
};
/** none 没说时间，bad 写得不对，past 已经过了，ended 重复的一次都没有了 */
export type Problem = 'none' | 'bad' | 'past' | 'ended';
export type Scheduled = { timing: Timing & { remindAt: number }; /** 时间是我们替他定的 */ guessed: boolean };

const MAX_MINUTES = 366 * 24 * 60;
const YEARS = 20;

export const single = (at: number): Scheduled['timing'] => ({ repeat: null, anchorDay: null, occurrenceAt: at, remindAt: at, nextAt: null, nagCount: 0 });

export function schedule(when: When, zone: string, now: number): Scheduled | Problem {
  const { date, time, deadline, inMinutes, repeat } = when;
  if ((date !== undefined && !isDate(date)) || (time !== undefined && !TIME.test(time)) || (deadline !== undefined && !isDate(deadline))) return 'bad';
  const today = localOf(now, zone).date;
  if ([date, deadline].some((d) => d && d > addDays(today, YEARS * 366))) return 'bad';
  if (repeat) {
    const wanted = toRepeating(when, zone, now);
    if (!wanted) return 'bad';
    const timing = startOf(wanted, zone, now);
    return timing ? { timing, guessed: time === undefined } : 'ended';
  }
  if (inMinutes !== undefined) return Number.isInteger(inMinutes) && inMinutes > 0 && inMinutes <= MAX_MINUTES ? { timing: single(now + inMinutes * MINUTE), guessed: false } : 'bad';
  const at = date ? atLocal(date, time ?? DEFAULT_TIME, zone) : deadline ? (time ? atLocal(addDays(deadline, -1), time, zone) : eveOf(deadline, zone)) : time ? soonest(time, zone, now) : null;
  if (at === null) return 'none';
  return at > now ? { timing: single(at), guessed: time === undefined } : 'past';
}

/** 只说了几点：今天还没到就今天，过了就明天 */
function soonest(time: string, zone: string, now: number): number | null {
  const { date } = localOf(now, zone);
  const today = atLocal(date, time, zone);
  return today !== null && today > now ? today : atLocal(addDays(date, 1), time, zone);
}

function toRepeating({ date, time = DEFAULT_TIME, repeat }: When, zone: string, now: number): Repeating | null {
  if (!repeat) return null;
  const { unit, every = 1, weekdays, monthDay, until } = repeat;
  const start = date ?? localOf(now, zone).date;
  if (monthDay !== undefined && !(Number.isInteger(monthDay) && monthDay >= 1 && monthDay <= 31)) return null;
  const made = toRepeat({ unit, every, time, from: start, until, weekdays: unit === 'week' ? (weekdays?.length ? weekdays : [weekdayOf(start)]) : undefined });
  if (!made) return null;
  const whole: Repeating = { repeat: made, anchorDay: unit === 'month' ? (monthDay ?? Number(start.slice(8))) : null };
  if (every === 1 || date) return whole;
  // “每两周的周三”没说从哪次开始：从最近的那个周三算起
  const first = nextOf({ ...whole, repeat: { ...made, every: 1 } }, zone, now);
  return first === null ? whole : { ...whole, repeat: { ...made, from: localOf(first, zone).date } };
}

const QUIET_FROM = '22:00';
const QUIET_TO = '08:00';
const NAG_ONCE = 30 * MINUTE;
const NAG_ON = HOUR;
/** 一直催的，一天最多再叫几次 */
const NAGS_A_DAY = 5;

/** 再叫的那次夜里不响，顺延到早上；自己定的时间不归这里管 */
function outOfNight(at: number, zone: string): number {
  const { date, time } = localOf(at, zone);
  const morning = time >= QUIET_FROM ? addDays(date, 1) : time < QUIET_TO ? date : null;
  return (morning && atLocal(morning, QUIET_TO, zone)) || at;
}

/** 刚叫完第 count 回（0 是原定的那次），没理会的话什么时候再叫 */
function nagAfter(nag: Item['nag'], count: number, zone: string, now: number): { at: number; count: number } | null {
  if (nag === 'off' || (nag === 'once' && count >= 1)) return null;
  if (nag === 'once') return { at: outOfNight(now + NAG_ONCE, zone), count: 1 };
  const today = localOf(now, zone).date;
  if (count >= NAGS_A_DAY) return { at: atLocal(addDays(today, 1), QUIET_TO, zone) ?? now + 12 * HOUR, count: 1 };
  const at = outOfNight(now + NAG_ON, zone);
  return { at, count: localOf(at, zone).date === today ? count + 1 : 1 };
}

const sooner = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

/** 叫完以后。没做完就到了下一次的并成一件，停机时错过好几次的也只算最近那次 */
export function afterCall(item: Item, { timezone }: Person, now: number): Timing {
  let { occurrenceAt, nextAt, nagCount } = item;
  const r = repeatOf(item);
  while (nextAt !== null && nextAt <= now) {
    occurrenceAt = nextAt;
    nagCount = 0;
    nextAt = r && nextOf(r, timezone, nextAt);
  }
  const nag = nagAfter(item.nag, nagCount, timezone, now);
  const remindAt = sooner(nag?.at ?? null, nextAt);
  return { occurrenceAt, nextAt, remindAt, nagCount: nag && remindAt === nag.at ? nag.count : nagCount };
}

/** 到了时间、还没做完的 */
export const isPending = (item: Item, now: number) => item.state !== 'done' && item.occurrenceAt !== null && item.occurrenceAt <= now;

/** 他自己说的“晚一小时”还没到：那时再叫。到点没理会、我们再催的那次不算 */
export const putOffTo = (item: Pick<Item, 'occurrenceAt' | 'remindAt' | 'nextAt' | 'nagCount'>, now: number): number | null => {
  const { remindAt: at } = item;
  return item.nagCount === 0 && at !== null && at > now && at !== item.nextAt && at !== item.occurrenceAt ? at : null;
};

/** 做完这一次。重复的接着等下一次，最后一次做完就整条做完 */
export function doneChange(item: Item, zone: string, now: number): Change {
  const r = repeatOf(item);
  const at = r && (item.nextAt !== null && item.nextAt > now ? item.nextAt : nextOf(r, zone, now));
  return at ? { occurrenceAt: at, remindAt: at, nextAt: nextOf(r, zone, at), nagCount: 0 } : { state: 'done', remindAt: null, nextAt: null };
}

/** 这一次还一声都没叫过：叫过以后 remindAt 一定会变 */
export const isUncalled = (item: Item) => item.state !== 'queued' && item.remindAt !== null && item.remindAt === item.occurrenceAt;

/** 晚点再叫。到那时已经该下一次了，就并到下一次。到了时间还没来得及叫的，是整个往后挪，不算叫过 */
export function laterChange(item: Item, at: number, zone: string, now: number): Change {
  const r = repeatOf(item);
  let { occurrenceAt, nextAt } = item;
  let uncalled = isUncalled(item);
  // 新的一次刚到，还没来得及叫
  while (nextAt !== null && nextAt <= now) {
    occurrenceAt = nextAt;
    nextAt = r && nextOf(r, zone, nextAt);
    uncalled = item.state !== 'queued';
  }
  const remindAt = sooner(at, nextAt);
  if (uncalled && remindAt === at) occurrenceAt = at;
  return { remindAt, nagCount: 0, ...(occurrenceAt !== item.occurrenceAt ? { occurrenceAt } : {}), ...(nextAt !== item.nextAt ? { nextAt } : {}) };
}

/** 晚点叫。还没到点的，从原定的时间往后推；不能变成现在就开始叫 */
export function putOff(item: Item, zone: string, now: number, by: number): Change {
  if (isPending(item, now)) return laterChange(item, now + by, zone, now);
  const at = (item.remindAt ?? now) + by;
  return repeatOf(item) ? onceChange(item, at, zone) : single(at);
}

/** 明天的这个时候：按原定的几点，不按点按钮的时间 */
export function tomorrowOf(item: Item, zone: string, now: number): number {
  const { time } = localOf(item.occurrenceAt ?? now, zone);
  return atLocal(addDays(localOf(now, zone).date, 1), time, zone) ?? now + 24 * HOUR;
}

/** 重复的只挪这一次 */
export function onceChange(item: Item, at: number, zone: string): Change {
  const r = repeatOf(item);
  // 挪到下一次或更后面：这一次就算了，等下一次
  return r && item.nextAt !== null && at >= item.nextAt ? { occurrenceAt: item.nextAt, remindAt: item.nextAt, nextAt: nextOf(r, zone, item.nextAt), nagCount: 0 } : { occurrenceAt: at, remindAt: at, nagCount: 0 };
}

/** 还没做完，又要叫 */
export function reopenChange(item: Item, zone: string, now: number, at = now + NAG_ONCE): Change {
  const r = repeatOf(item);
  return { state: 'open', occurrenceAt: at, remindAt: at, nextAt: r && nextOf(r, zone, at), nagCount: 0 };
}

/** 催不催。已经叫过、在等他做完的，排好的那次再叫也跟着改 */
export function nagChange(item: Item, nag: Item['nag'], zone: string, now: number): Change {
  // 正在发的那次照发。他自己说的晚一小时还没到，不动
  if (item.state === 'queued') return { nag };
  const waiting = item.remindAt === null || item.remindAt === item.nextAt || item.nagCount > 0;
  if (!isPending(item, now) || !waiting) return { nag };
  const next = nag === 'off' ? null : nagAfter(nag, 0, zone, now);
  // 刚排上、还没发出去的那次照发
  return { keep: true, nag, remindAt: sooner(next?.at ?? null, item.nextAt), nagCount: next?.count ?? 0 };
}

/** 换了时区：重复的照新时区重算，只叫一次的那个时刻不变。没有要改的返回 null */
export function rezoneChange(item: Item, zone: string, now: number, before: string): Change | null {
  const r = repeatOf(item);
  if (!r || item.state !== 'open') return null;
  if (!isPending(item, now)) {
    // 单独挪过这一次的，那个时刻不变
    const at0 = item.occurrenceAt;
    if (at0 === null || item.remindAt !== at0 || nextOf(r, before, at0 - 1) !== at0) {
      const day = item.nextAt && atLocal(localOf(item.nextAt, before).date, r.repeat.time, zone);
      return { nextAt: day && day > Math.max(now, item.remindAt ?? 0) ? day : nextOf(r, zone, Math.max(now, item.remindAt ?? now)) };
    }
    // 还是那一天：提前做完的，不能又回到今天
    const same = atLocal(localOf(at0, before).date, r.repeat.time, zone);
    const at = same !== null && same > now ? same : nextOf(r, zone, now);
    return at === null || at === item.remindAt ? null : { occurrenceAt: at, remindAt: at, nextAt: nextOf(r, zone, at) };
  }
  const nextAt = nextOf(r, zone, now);
  if (nextAt === item.nextAt) return null;
  return { keep: true, nextAt, remindAt: item.remindAt === item.nextAt ? nextAt : sooner(item.remindAt, nextAt) };
}
