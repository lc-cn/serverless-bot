'use client';

import { useSyncExternalStore } from 'react';
import { useLocale } from 'next-intl';
import { APP_TIME_ZONE } from '@/i18n/constants';

const subscribe = () => () => {};

/** 按浏览器所在时区显示时间；服务端不知道时区，先按 UTC 渲染，到浏览器后换成本地时间 */
export function LocalTime({ value, seconds = false, zone }: { value: number; seconds?: boolean; /** 不用浏览器的时区，按这个时区显示 */ zone?: string }) {
  const locale = useLocale();
  const timeZone = useSyncExternalStore(subscribe, () => undefined, () => APP_TIME_ZONE);
  return (
    <time dateTime={new Date(value).toISOString()}>
      {new Intl.DateTimeFormat(locale, {
        // 12/25/26 和 25/12/26 容易看错，英文写月份
        dateStyle: locale === 'en' ? 'medium' : 'short',
        timeStyle: seconds ? 'medium' : 'short',
        hourCycle: 'h23',
        timeZone: zone || timeZone,
      }).format(value)}
    </time>
  );
}
