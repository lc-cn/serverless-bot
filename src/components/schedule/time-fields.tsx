'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { REPEATS, toCron, type Repeat, type ScheduleTime } from '@/lib/shared/schedule-time';

const CUSTOM = 'custom';

/** 每隔多久、几点；custom 不传时没有“自定义” */
export function TimeFields({
  at,
  onChange,
  custom,
}: {
  at: ScheduleTime;
  onChange: (at: ScheduleTime) => void;
  custom?: { on: boolean; cron: string; setOn: (on: boolean) => void; setCron: (cron: string) => void };
}) {
  const t = useTranslations('Dashboard.schedule');
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Select
          value={custom?.on ? CUSTOM : at.repeat}
          onValueChange={(key) => {
            custom?.setOn(key === CUSTOM);
            if (key === CUSTOM) custom?.setCron(toCron(at));
            else onChange({ ...at, repeat: key as Repeat });
          }}
        >
          <SelectTrigger id="task-repeat" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {REPEATS.map((key) => (
              <SelectItem key={key} value={key}>
                {t(`preset.${key}`)}
              </SelectItem>
            ))}
            {custom ? <SelectItem value={CUSTOM}>{t('preset.custom')}</SelectItem> : null}
          </SelectContent>
        </Select>
        {custom?.on ? (
          <Input className="w-48 font-mono" required aria-label={t('cron')} value={custom.cron} onChange={(e) => custom.setCron(e.target.value)} />
        ) : (
          <>
            {at.repeat === 'weekly' ? (
              <Select value={String(at.weekday)} onValueChange={(day) => onChange({ ...at, weekday: Number(day) })}>
                <SelectTrigger className="w-28" aria-label={t('weekdayLabel')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {([1, 2, 3, 4, 5, 6, 0] as const).map((day) => (
                    <SelectItem key={day} value={String(day)}>
                      {t(`weekday.${day}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            {at.repeat === 'monthly' ? (
              <Select value={String(at.day)} onValueChange={(day) => onChange({ ...at, day: Number(day) })}>
                <SelectTrigger className="w-28" aria-label={t('dayLabel')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((day) => (
                    <SelectItem key={day} value={day}>
                      {t('dayN', { day })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Input
              type="time"
              required
              className="w-32"
              aria-label={t('time')}
              value={at.time}
              onChange={(e) => e.target.value && onChange({ ...at, time: e.target.value })}
            />
          </>
        )}
      </div>
      {custom?.on ? <p className="text-xs text-muted-foreground">{t('cronHint')}</p> : null}
      {!custom?.on && at.repeat === 'hourly' ? <p className="text-xs text-muted-foreground">{t('hourlyHint')}</p> : null}
      {!custom?.on && at.repeat === 'monthly' && at.day > 28 ? <p className="text-xs text-muted-foreground">{t('shortMonthHint')}</p> : null}
    </>
  );
}
