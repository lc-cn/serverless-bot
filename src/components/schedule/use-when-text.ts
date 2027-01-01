'use client';

import { useTranslations } from 'next-intl';
import { daysOf, fromCron } from '@/lib/shared/schedule-time';

/** 把 Cron 说成“每天 09:00”；自定义的原样显示 */
export function useWhenText() {
  const t = useTranslations('Dashboard.schedule');
  return (cron: string) => {
    const at = fromCron(cron);
    if (!at) return cron;
    const { repeat, time, day, date = '' } = at;
    return t(`whenText.${repeat}`, { time, date, minute: Number(time.slice(3)), day, weekday: daysOf(at).map((x) => t(`weekday.${x}` as 'weekday.0')).join(t('comma')) });
  };
}
