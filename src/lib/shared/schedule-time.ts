/** 定时的几种常用重复方式；其余写法是 custom，直接编辑 Cron 表达式 */
export const REPEATS = ['once', 'daily', 'weekdays', 'weekly', 'monthly', 'hourly'] as const;
export type Repeat = (typeof REPEATS)[number];
export type ScheduleTime = {
  repeat: Repeat;
  /** HH:mm；每小时只用到分钟 */
  time: string;
  /** 0 是周日 */
  weekday: number;
  /** 每周不止一天时，是哪几天 */
  days?: number[];
  day: number;
  /** 只发一次的那天，YYYY-MM-DD */
  date?: string;
};

/** 那个时区的今天，往后数几天 */
export const dateIn = (timeZone: string, days = 0, now = Date.now()) => new Date(now + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: timeZone || 'UTC' });

/** 那个时区现在是几点；时区不对时返回 null */
export function localHour(timeZone: string, now = Date.now()): number | null {
  try {
    return Number(new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', hour: '2-digit', hourCycle: 'h23' }).format(now));
  } catch {
    return null;
  }
}

/** 某个时区的几月几日几点，换成时间戳；日期或时区不对时返回 null */
export function zonedTime(date: string, time: string, timeZone: string): number | null {
  const wall = Date.parse(`${date}T${time}:00Z`);
  // 2 月 30 日会被当成 3 月 2 日
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 10) !== date) return null;
  try {
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const wallAt = (t: number) => {
      const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, x.value]));
      return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
    };
    // 前后一天的时差各试一次。调回冬令时多出来的那一小时取早的
    const before = wallAt(wall - 86_400_000) - (wall - 86_400_000);
    const after = wallAt(wall + 86_400_000) - (wall + 86_400_000);
    const found = [wall - before, wall - after].filter((t) => wallAt(t) === wall);
    // 拨快时跳过的时刻（02:30）往后顺延成 03:30
    return found.length ? Math.min(...found) : wall - before;
  } catch {
    return null;
  }
}

/** 每周发的是哪几天，从周一排起 */
export const daysOf = ({ weekday, days }: Pick<ScheduleTime, 'weekday' | 'days'>) => [...new Set(days?.length ? days : [weekday])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** 只发一次的写成 once 2026-12-30 09:30，其余是 Cron 表达式 */
export const readOnce = (cron: string) => /^once (\d{4}-\d{2}-\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(cron.trim());

/** 只发一次的，时间已经过了或日期不对 */
export const isPast = ({ repeat, date, time }: ScheduleTime, timeZone: string, now = Date.now()) => repeat === 'once' && (zonedTime(date ?? '', time, timeZone) ?? 0) <= now;

export function toCron({ repeat, time, weekday, days, day, date }: ScheduleTime): string {
  const [hour, minute] = time.split(':').map(Number);
  const at = `${minute} ${hour}`;
  switch (repeat) {
    case 'once':
      return `once ${date ?? ''} ${time}`;
    case 'hourly':
      return `${minute} * * * *`;
    case 'daily':
      return `${at} * * *`;
    case 'weekdays':
      return `${at} * * 1-5`;
    case 'weekly':
      return `${at} * * ${daysOf({ weekday, days }).sort((a, b) => a - b).join(',')}`;
    case 'monthly':
      return `${at} ${day} * *`;
  }
}

/** 认不出来时返回 null */
export function fromCron(cron: string): ScheduleTime | null {
  const once = readOnce(cron);
  if (once) return { repeat: 'once', time: once[2], weekday: 1, day: 1, date: once[1] };
  const [minute, hour, day, month, weekday, ...rest] = cron.trim().split(/\s+/);
  const base: ScheduleTime = { repeat: 'daily', time: '09:00', weekday: 1, day: 1 };
  const time = `${(hour === '*' ? '0' : (hour ?? '')).padStart(2, '0')}:${(minute ?? '').padStart(2, '0')}`;
  if (rest.length || month !== '*' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  if (hour === '*') return day === '*' && weekday === '*' ? { ...base, repeat: 'hourly', time } : null;
  if (day === '*') {
    if (weekday === '*') return { ...base, time };
    if (weekday === '1-5') return { ...base, repeat: 'weekdays', time };
    if (!/^[0-7](,[0-7])*$/.test(weekday)) return null;
    const days = daysOf({ weekday: 1, days: weekday.split(',').map((x) => Number(x) % 7) });
    return { ...base, repeat: 'weekly', time, weekday: days[0], ...(days.length > 1 ? { days } : {}) };
  }
  if (weekday !== '*' || !/^([1-9]|[12]\d|3[01])$/.test(day)) return null;
  return { ...base, repeat: 'monthly', time, day: Number(day) };
}
