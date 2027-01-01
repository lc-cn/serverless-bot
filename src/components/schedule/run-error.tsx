'use client';

import { useTranslations } from 'next-intl';
import { troubleOf } from '@/lib/notices/send-errors';

/** 没发成的原因：认得的说成看得懂的话，不认得的照平台说的写 */
export function RunError({ error, prefix = '' }: { error: string; prefix?: string }) {
  const t = useTranslations('Dashboard.schedule');
  const trouble = troubleOf(error);
  // 我们自己写的是一个英文词，平台说的是一句话
  const known = /^\w+$/.test(error) && t.has(`reason.${error}`) ? error : trouble === 'failed' ? null : trouble;
  return <>{prefix + (known ? t(`reason.${known}`) : error)}</>;
}
