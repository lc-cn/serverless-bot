'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { dateIn, isPast, REPEATS, toCron, type Repeat, type ScheduleTime } from '@/lib/shared/schedule-time';

const CUSTOM = 'custom';

/** 系统的时间框会按浏览器语言显示成上午、下午，这里固定用 24 小时 */
function TimePart({ label, count, value, onChange }: { label: string; count: number; value: string; onChange: (value: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-20 tabular-nums" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {Array.from({ length: count }, (_, i) => String(i).padStart(2, '0')).map((part) => (
          <SelectItem key={part} value={part}>
            {part}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** 几点几分 */
export function TimeOfDay({ value, onChange, minuteOnly = false }: { /** HH:mm */ value: string; onChange: (value: string) => void; minuteOnly?: boolean }) {
  const t = useTranslations('Dashboard.schedule');
  const [hour, minute] = value.split(':');
  return (
    <span className="flex items-center gap-1.5" role="group" aria-label={t('time')}>
      {minuteOnly ? null : (
        <>
          <TimePart label={t('hour')} count={24} value={hour} onChange={(h) => onChange(`${h}:${minute}`)} />
          <span aria-hidden>:</span>
        </>
      )}
      <TimePart label={t('minute')} count={60} value={minute} onChange={(m) => onChange(`${hour}:${m}`)} />
    </span>
  );
}

/** 每隔多久、几点；custom 不传时没有“自定义” */
export function TimeFields({
  at,
  onChange,
  custom,
  children,
  timezone,
  repeats = REPEATS,
}: {
  at: ScheduleTime;
  onChange: (at: ScheduleTime) => void;
  custom?: { on: boolean; cron: string; setOn: (on: boolean) => void; setCron: (cron: string) => void };
  timezone: string;
  /** 能选哪几种重复 */
  repeats?: readonly Repeat[];
  /** 放在同一行的时区 */
  children?: React.ReactNode;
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
            else onChange({ ...at, repeat: key as Repeat, ...(key === 'once' && !at.date ? { date: dateIn(timezone, 1) } : {}) });
          }}
        >
          <SelectTrigger id="task-repeat" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {repeats.map((key) => (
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
            {at.repeat === 'once' ? (
              <Input type="date" required className="w-40" aria-label={t('date')} min={dateIn(timezone)} value={at.date ?? ''} onChange={(e) => onChange({ ...at, date: e.target.value || undefined })} />
            ) : null}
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
            <TimeOfDay value={at.time} onChange={(time) => onChange({ ...at, time })} minuteOnly={at.repeat === 'hourly'} />
          </>
        )}
        {children}
      </div>
      {custom?.on ? <p className="text-xs text-muted-foreground">{t('cronHint')}</p> : null}
      {!custom?.on && isPast(at, timezone) ? <p className="text-xs text-warning">{t('past')}</p> : null}
      {!custom?.on && at.repeat === 'hourly' ? <p className="text-xs text-muted-foreground">{t('hourlyHint')}</p> : null}
      {!custom?.on && at.repeat === 'monthly' && at.day > 28 ? <p className="text-xs text-muted-foreground">{t('shortMonthHint')}</p> : null}
    </>
  );
}
