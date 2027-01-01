'use client';

import { useTranslations } from 'next-intl';
import { troubleOf } from '@/lib/notices/send-errors';

/** 飞书、钉钉的群机器人因为关键词或签名没收下 */
const REFUSED = /\b(?:19021|19024|310000)\b/;

/** 没发成的原因：认得的说成看得懂的话，不认得的照平台说的写 */
export function RunError({ error, prefix = '' }: { error: string; prefix?: string }) {
  const t = useTranslations('Dashboard.schedule');
  const trouble = troubleOf(error);
  // 我们自己写的是一个英文词，平台说的是一句话
  const known = REFUSED.test(error) ? 'keyword' : /^\w+$/.test(error) && t.has(`reason.${error}`) ? error : trouble === 'failed' ? null : trouble;
  return <>{prefix + (known ? t(`reason.${known}`) : error)}</>;
}

function useNames() {
  const t = useTranslations('Dashboard.schedule');
  return (names: readonly string[]) => (names.length > 3 ? t('toMany', { names: names.slice(0, 3).join(t('comma')), count: names.length }) : names.join(t('comma')));
}

/** 只发出了一部分时，写明谁没收到 */
export function Missed({ names }: { names?: readonly string[] }) {
  const t = useTranslations('Dashboard.schedule');
  const list = useNames();
  return names?.length ? <> · {t('missed', { names: list(names) })}</> : null;
}

/** 收件人里谁退订了 */
export function OptedOut({ names }: { names?: readonly string[] }) {
  const t = useTranslations('Dashboard.schedule');
  const list = useNames();
  return names?.length ? <p className="break-words text-xs text-warning">{t('optedOut', { names: list(names) })}</p> : null;
}
