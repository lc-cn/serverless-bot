import { LISTS_READY } from '@/lib/notices/feed/config';
import type { HookConfig } from '@/lib/notices/hook/config';
import type { NoticeKind } from '@/lib/notices/settings';
import type { ScheduleTime } from './schedule-time';

/** 新建定时消息时可以直接用的例子，文案在 Dashboard.schedule.examples */
export const SCHEDULE_EXAMPLES = [
  { key: 'report', at: { repeat: 'weekdays', time: '17:30', weekday: 1, day: 1 } },
  { key: 'activity', at: { repeat: 'weekly', time: '20:00', weekday: 5, day: 1 } },
  { key: 'morning', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 } },
  { key: 'bill', at: { repeat: 'monthly', time: '09:00', weekday: 1, day: 1 } },
] as const satisfies readonly { key: string; at: ScheduleTime }[];

/** 有新情况才发的例子，文案在 Notices.examples；那种来源做好了才显示 */
export const NOTICE_EXAMPLES = [
  // 学校的通知页大多没有自带更新列表
  ...(LISTS_READY ? [{ key: 'school', kind: 'feed' } as const] : []),
  { key: 'release', kind: 'feed' },
  { key: 'signup', kind: 'hook', config: { app: 'jinshuju' } },
] as const satisfies readonly { key: string; kind: NoticeKind; config?: Partial<HookConfig> }[];
