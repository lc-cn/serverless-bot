export type WorkHours = { from: string; to: string; /** 0 是周日 */ days: number[] };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 现在在不在这个时段里。跨过半夜的，半夜以后算前一天的 */
export function isWithin({ from, to, days }: WorkHours, timeZone: string, now = new Date()): boolean {
  const time = now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  const day = DAYS.indexOf(now.toLocaleDateString('en-US', { timeZone, weekday: 'short' }));
  if (from < to) return days.includes(day) && time >= from && time < to;
  return (days.includes(day) && time >= from) || (days.includes((day + 6) % 7) && time < to);
}
