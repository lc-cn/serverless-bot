'use client';

import { useSyncExternalStore } from 'react';
import { useLocale } from 'next-intl';
import { APP_TIME_ZONE } from '@/i18n/constants';

const subscribe = () => () => {};
const DAY_MS = 24 * 60 * 60 * 1000;

/** 列表里的时间：今天只写几点，昨天写“昨天”，更早写日期 */
export function ShortTime({ value, className }: { value: number; className?: string }) {
  const locale = useLocale();
  // 服务端不知道时区，先按 UTC 渲染，到浏览器后换成本地时间
  const local = useSyncExternalStore(subscribe, () => true, () => false);
  const timeZone = local ? undefined : APP_TIME_ZONE;
  const day = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(at);
  const now = Date.now();
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(value);
  const text =
    day(value) === day(now)
      ? format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      : day(value) === day(now - DAY_MS)
        ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day')
        : format({ month: locale === 'en' ? 'short' : 'numeric', day: 'numeric' });
  return (
    <time dateTime={new Date(value).toISOString()} className={className} suppressHydrationWarning>
      {text}
    </time>
  );
}
