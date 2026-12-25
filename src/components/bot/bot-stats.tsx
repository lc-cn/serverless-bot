'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { ErrorAlert, LoadingBlock, StatCard, StatGrid } from '@/components/ui/page';
import { Segmented } from '@/components/ui/segmented';
import type { BotCounts, BotStats as Stats } from '@/lib/bots/bot-stats';
import { errorText } from '@/lib/http/api-wire-error';
import { cn } from '@/lib/shared/utils';

const RANGES = ['1', '7', '30'] as const;

/** 当地时间 n 天前的零点；用日期运算，夏令时切换那天也对 */
function dayStart(daysAgo: number): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime();
}

function DailyChart({ days }: { days: { start: number; received: number; replied: number; failed: number }[] }) {
  const t = useTranslations('BotStats');
  const format = useFormatter();
  const locale = useLocale();
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.received));
  const date = (at: number) => new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'numeric', day: 'numeric' }).format(at);
  const shown = active === null ? null : days[active];

  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="text-base font-semibold">{t('daily')}</span>
        <span className="text-xs text-muted-foreground" aria-hidden>
          {shown
            ? t('dayDetail', {
                date: date(shown.start),
                received: format.number(shown.received),
                replied: format.number(shown.replied),
                failed: format.number(shown.failed),
              })
            : t('peak', { value: format.number(max) })}
        </span>
      </figcaption>
      <div className={cn('flex items-stretch gap-0.5 border-b border-border', max < 10 ? 'h-24' : 'h-40')} aria-hidden onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => (
          <div
            key={d.start}
            className="flex min-w-0 flex-1 cursor-default items-end justify-center"
            onMouseEnter={() => setActive(i)}
            onClick={() => setActive(i)}
          >
            <div
              className={cn('flex w-full max-w-8 flex-col gap-0.5 overflow-hidden rounded-t transition-opacity', active !== null && active !== i && 'opacity-50')}
              style={{ height: `${(d.received / max) * 100}%`, minHeight: d.received > 0 ? 3 : 0 }}
            >
              <div className="bg-border" style={{ flexGrow: Math.max(0, d.received - d.replied - d.failed) }} />
              <div className="bg-destructive" style={{ flexGrow: d.failed }} />
              <div className="bg-primary" style={{ flexGrow: Math.min(d.replied, d.received) }} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex gap-0.5 text-xs tabular-nums text-muted-foreground" aria-hidden>
        {days.map((d, i) => (
          <span key={d.start} className="flex min-w-0 flex-1 justify-center whitespace-nowrap">
            {/* 天数多时隔几天写一个 */}
            {(days.length - 1 - i) % Math.ceil(days.length / 7) === 0 ? date(d.start) : null}
          </span>
        ))}
      </div>
      <div className="flex gap-4 text-xs text-muted-foreground" aria-hidden>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-primary" />
          {t('replied')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-border" />
          {t('unanswered')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-destructive" />
          {t('failed')}
        </span>
      </div>
      <table className="sr-only">
        <caption>{t('daily')}</caption>
        <thead>
          <tr>
            <th>{t('date')}</th>
            <th>{t('received')}</th>
            <th>{t('replied')}</th>
            <th>{t('failed')}</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.start}>
              <td>{date(d.start)}</td>
              <td>{d.received}</td>
              <td>{d.replied}</td>
              <td>{d.failed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export function BotStats({ botId }: { botId: string }) {
  const t = useTranslations('BotStats');
  const format = useFormatter();
  const [range, setRange] = useState<(typeof RANGES)[number]>('1');
  const [loaded, setLoaded] = useState<{ days: number; stats: Stats } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stale = false;
    (async () => {
      const url = `/api/bots/${encodeURIComponent(botId)}/stats?since=${dayStart(Number(range) - 1)}`;
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (stale) return;
      if (res?.ok) {
        setLoaded({ days: Number(range), stats: data });
        setError('');
      } else {
        setError(errorText(data, t('loadFailed')));
      }
    })();
    return () => {
      stale = true;
    };
  }, [botId, range, t]);

  const stats = loaded?.stats;
  const sum = (key: keyof BotCounts, from = 0, to = Infinity) =>
    stats?.slots.reduce((n, h) => (h.at >= from && h.at < to ? n + h[key] : n), 0) ?? 0;
  const received = sum('received');
  const rangeName = (days: number) => (days === 1 ? t('today') : t('range', { days }));
  const replied = sum('replied');
  const share = (value: number) => (received ? t('share', { value: format.number(value / received, { style: 'percent' }) }) : '—');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label={t('rangeLabel')} value={range} onChange={setRange} options={RANGES.map((value) => ({ value, label: rangeName(Number(value)) }))} />
        <p className="text-xs text-muted-foreground">{t('hint')}</p>
      </div>
      {error ? <ErrorAlert error={error} /> : null}
      {!loaded && !error ? (
        <Card className="p-5">
          <LoadingBlock label={t('loading')} lines={4} />
        </Card>
      ) : null}
      {stats && received > 0 ? (
        <>
          <StatGrid label={rangeName(loaded.days)}>
            <StatCard label={t('received')} value={format.number(received)} sub={t('fromPeople', { count: format.number(stats.chatters.active) })} />
            <StatCard label={t('replied')} value={format.number(replied)} sub={sum('ai') > 0 ? `${share(replied)} · ${t('ai', { count: format.number(sum('ai')) })}` : share(replied)} />
            <StatCard label={t('unanswered')} value={format.number(Math.max(0, received - replied - sum('failed')))} sub={t(received - replied - sum('failed') > 0 ? 'unansweredHint' : 'noneMissed')} />
            <StatCard label={t('failed')} value={format.number(sum('failed'))} sub={t(sum('failed') ? 'failedHint' : 'noneFailed')} tone="danger" />
          </StatGrid>
          {loaded.days > 1 ? (
          <Card className="p-5">
            <DailyChart
              days={Array.from({ length: loaded.days }, (_, i) => {
                const start = dayStart(loaded.days - 1 - i);
                const end = dayStart(loaded.days - 2 - i);
                return { start, received: sum('received', start, end), replied: sum('replied', start, end), failed: sum('failed', start, end) };
              })}
            />
          </Card>
          ) : null}
        </>
      ) : stats ? (
        <Card className="p-5 text-sm text-muted-foreground">{t(loaded.days === 1 ? 'nobodyToday' : 'nobody')}</Card>
      ) : null}
    </div>
  );
}
