import type { ScheduleTime } from './schedule-time';

/** 新建定时消息时可以直接用的例子，文案在 Dashboard.schedule.examples */
export const SCHEDULE_EXAMPLES = [
  { key: 'report', at: { repeat: 'weekdays', time: '17:30', weekday: 1, day: 1 } },
  { key: 'activity', at: { repeat: 'weekly', time: '20:00', weekday: 5, day: 1 } },
  { key: 'morning', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 } },
  { key: 'bill', at: { repeat: 'monthly', time: '09:00', weekday: 1, day: 1 } },
] as const satisfies readonly { key: string; at: ScheduleTime }[];
