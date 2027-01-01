export type WorkHours = { from: string; to: string; /** 0 是周日 */ days: number[] };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 现在在不在这个时段里。跨过半夜的，半夜以后算前一天的 */
export function isWithin({ from, to, days }: WorkHours, timeZone: string, now = new Date()): boolean {
  const time = now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  const day = DAYS.indexOf(now.toLocaleDateString('en-US', { timeZone, weekday: 'short' }));
  if (from < to) return days.includes(day) && time >= from && time < to;
  return (days.includes(day) && time >= from) || (days.includes((day + 6) % 7) && time < to);
}

const ZH_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 下班留言里写着“09:00 到 18:00”，明天休息时要说清下次是哪天：“周一 09:00 到 18:00” */
export function withDay(text: string, hours: WorkHours, timeZone: string, now = new Date()): string {
  const { from, to, days } = hours;
  const at = [`${from} 到 ${to}`, `from ${from} to ${to}`].find((x) => text.includes(x));
  if (!at || days.length === 0 || days.length === 7) return text;
  const today = DAYS.indexOf(now.toLocaleDateString('en-US', { timeZone, weekday: 'short' }));
  const opened = now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }) >= from;
  const next = [0, 1, 2, 3, 4, 5, 6, 7].find((n) => days.includes((today + n) % 7) && (n > 0 || !opened))!;
  if (next === 0) return text;
  const day = (today + next) % 7;
  return text.replace(at, at.startsWith('from') ? `on ${EN_DAYS[day]} ${at}` : `${ZH_DAYS[day]} ${at}`);
}
