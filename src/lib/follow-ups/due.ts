export const UNITS = ['minute', 'hour', 'day'] as const;
export type Unit = (typeof UNITS)[number];
const MINUTES: Record<Unit, number> = { minute: 1, hour: 60, day: 24 * 60 };

/** 这段时间不打扰人，到早上再发 */
export const QUIET = { from: 22, to: 9 } as const;

/** 从现在起过多久；按小时、按天算的，半夜到点会挪到早上。timeZone 写得不对时不挪 */
export function dueAfter(amount: number, unit: Unit, timeZone: string, now = Date.now()): number {
  const due = now + amount * MINUTES[unit] * 60_000;
  if (unit === 'minute') return due;
  let time: string;
  try {
    time = new Date(due).toLocaleTimeString('en-GB', { timeZone: timeZone || 'UTC', hour: '2-digit', minute: '2-digit' });
  } catch {
    return due;
  }
  const [hour, minute] = time.split(':').map(Number);
  if (hour >= QUIET.to && hour < QUIET.from) return due;
  return due + ((((QUIET.to - hour + 24) % 24) * 60 - minute) * 60_000);
}
