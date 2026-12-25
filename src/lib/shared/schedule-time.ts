/** 定时的几种常用重复方式；其余写法是 custom，直接编辑 Cron 表达式 */
export const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'hourly'] as const;
export type Repeat = (typeof REPEATS)[number];
export type ScheduleTime = {
  repeat: Repeat;
  /** HH:mm；每小时只用到分钟 */
  time: string;
  /** 0 是周日 */
  weekday: number;
  day: number;
};

export function toCron({ repeat, time, weekday, day }: ScheduleTime): string {
  const [hour, minute] = time.split(':').map(Number);
  const at = `${minute} ${hour}`;
  switch (repeat) {
    case 'hourly':
      return `${minute} * * * *`;
    case 'daily':
      return `${at} * * *`;
    case 'weekdays':
      return `${at} * * 1-5`;
    case 'weekly':
      return `${at} * * ${weekday}`;
    case 'monthly':
      return `${at} ${day} * *`;
  }
}

/** 认不出来时返回 null */
export function fromCron(cron: string): ScheduleTime | null {
  const [minute, hour, day, month, weekday, ...rest] = cron.trim().split(/\s+/);
  const base: ScheduleTime = { repeat: 'daily', time: '09:00', weekday: 1, day: 1 };
  const time = `${(hour === '*' ? '0' : (hour ?? '')).padStart(2, '0')}:${(minute ?? '').padStart(2, '0')}`;
  if (rest.length || month !== '*' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  if (hour === '*') return day === '*' && weekday === '*' ? { ...base, repeat: 'hourly', time } : null;
  if (day === '*') {
    if (weekday === '*') return { ...base, time };
    if (weekday === '1-5') return { ...base, repeat: 'weekdays', time };
    return /^[0-7]$/.test(weekday) ? { ...base, repeat: 'weekly', time, weekday: Number(weekday) % 7 } : null;
  }
  if (weekday !== '*' || !/^([1-9]|[12]\d|3[01])$/.test(day)) return null;
  return { ...base, repeat: 'monthly', time, day: Number(day) };
}
