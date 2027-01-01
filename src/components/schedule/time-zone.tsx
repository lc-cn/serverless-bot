'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const COMMON = [
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Asia/Bangkok',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Europe/Moscow',
  'Europe/Paris',
  'Europe/London',
  'America/Sao_Paulo',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
];
/** 和北京时间完全一样的地区 */
const BEIJING = ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'PRC'];

/** “北京时间”“日本标准时间”；不认识的原样显示 */
export function useZoneName() {
  const t = useTranslations('Dashboard.schedule');
  const locale = useLocale();
  return (zone: string) => {
    if (BEIJING.includes(zone)) return t('beijing');
    try {
      const part = (style: 'longGeneric' | 'shortOffset') =>
        new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: style }).formatToParts().find((p) => p.type === 'timeZoneName')?.value ?? zone;
      return zone === 'UTC' ? t('utc') : `${part('longGeneric')} (${part('shortOffset')})`;
    } catch {
      return zone;
    }
  };
}

export function TimeZoneSelect({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const t = useTranslations('Dashboard.schedule');
  const zoneName = useZoneName();
  const zones = COMMON.includes(value) || !value ? COMMON : [value, ...COMMON];
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-fit min-w-0 max-w-full gap-2" aria-label={t('timezone')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72 w-auto min-w-(--radix-select-trigger-width)">
        {zones.map((zone) => (
          <SelectItem key={zone} value={zone}>
            {zoneName(zone)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
