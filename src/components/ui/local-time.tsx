'use client';

import { useSyncExternalStore } from 'react';
import { useLocale } from 'next-intl';
import { APP_TIME_ZONE } from '@/i18n/constants';

const subscribe = () => () => {};

/** 按浏览器所在时区显示时间；服务端不知道时区，先按 UTC 渲染，到浏览器后换成本地时间 */
export function LocalTime({ value, seconds = false }: { value: number; seconds?: boolean }) {
  const locale = useLocale();
  const timeZone = useSyncExternalStore(subscribe, () => undefined, () => APP_TIME_ZONE);
  return (
    <time dateTime={new Date(value).toISOString()}>
      {new Intl.DateTimeFormat(locale, {
        dateStyle: 'short',
        timeStyle: seconds ? 'medium' : 'short',
        timeZone,
      }).format(value)}
    </time>
  );
}
