import { zonedTime } from '@/lib/shared/schedule-time';

/** 他当地的日期和时间，和时间戳互相换；回执里怎么说一个时间 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 没说几点时 */
export const DEFAULT_TIME = '09:00';
/** 只说了截止日时，前一天的这个时候 */
const EVE_TIME = '20:00';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const isDate = (date: string) => DATE.test(date) && !Number.isNaN(utc(date)) && new Date(utc(date)).toISOString().slice(0, 10) === date;
export const addDays = (date: string, days: number) => new Date(utc(date) + days * DAY).toISOString().slice(0, 10);
/** 0 是周日 */
export const weekdayOf = (date: string) => new Date(utc(date)).getUTCDay();
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY);
export const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const makeDate = (year: number, month: number, day: number) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
export const makeTime = (hour: number, minute = 0) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/** 一个时刻在他那里是几号几点 */
export function localOf(at: number, zone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** 他当地的几月几日几点。日期不对返回 null；夏令时跳过的时刻往后顺延 */
export const atLocal = (date: string, time: string, zone: string): number | null => (isDate(date) && TIME.test(time) ? zonedTime(date, time, zone) : null);

/** 截止日的前一天晚上 */
export const eveOf = (deadline: string, zone: string): number | null => (isDate(deadline) ? atLocal(addDays(deadline, -1), EVE_TIME, zone) : null);

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const weekdayName = (day: number, zh: boolean) => (zh ? WEEKDAYS : WEEKDAYS_EN)[day];
export const monthName = (month: number) => MONTHS_EN[month - 1];

/** 下午3:00。带上早晚，免得三点看成凌晨 */
export function sayClock(time: string, zh: boolean): string {
  const [hour, minute] = time.split(':').map(Number);
  const h12 = `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`;
  if (!zh) return `${h12} ${hour < 12 ? 'AM' : 'PM'}`;
  if (hour === 0) return `凌晨0:${String(minute).padStart(2, '0')}`;
  return `${hour < 6 ? '凌晨' : hour < 10 ? '早上' : hour < 12 ? '上午' : hour < 13 ? '中午' : hour < 18 ? '下午' : '晚上'}${h12}`;
}

/** 1月5日 周二；不是今年的带上年份 */
export function sayDate(date: string, today: string, zh: boolean): string {
  const [year, month, day] = date.split('-').map(Number);
  const other = date.slice(0, 4) !== today.slice(0, 4);
  return zh ? `${other ? `${year}年` : ''}${month}月${day}日 ${weekdayName(weekdayOf(date), true)}` : `${weekdayName(weekdayOf(date), false)}, ${monthName(month)} ${day}${other ? `, ${year}` : ''}`;
}

/** 明天（1月5日 周二）下午3:00 */
export function sayTime(at: number, zone: string, now: number, zh: boolean): string {
  const { date, time } = localOf(at, zone);
  const today = localOf(now, zone).date;
  const near = (zh ? ['今天', '明天', '后天'] : ['today', 'tomorrow'])[daysBetween(today, date)];
  const day = sayDate(date, today, zh);
  const shown = near ? (zh ? `${near}（${day}）` : `${near} (${day})`) : day;
  return zh ? `${shown}${near ? '' : ' '}${sayClock(time, true)}` : `${shown} at ${sayClock(time, false)}`;
}
