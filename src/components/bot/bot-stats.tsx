'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { BotCounts, BotStats as Stats } from '@/lib/bots/bot-stats';
import { errorText } from '@/lib/http/api-wire-error';
import { cn } from '@/lib/shared/utils';

const RANGES = [7, 30] as const;

/** 当地时间 n 天前的零点；用日期运算，夏令时切换那天也对 */
function dayStart(daysAgo: number): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime();
}

function DailyChart({ days }: { days: { start: number; received: number; replied: number }[] }) {
  const t = useTranslations('BotStats');
  const format = useFormatter();
  const locale = useLocale();
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.received));
  const date = (at: number) => new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format(at);
  const shown = active === null ? null : days[active];

  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{t('daily')}</span>
        <span className="text-xs text-muted-foreground" aria-hidden>
          {shown
            ? t('dayDetail', {
                date: date(shown.start),
                received: format.number(shown.received),
                replied: format.number(shown.replied),
              })
            : t('peak', { value: format.number(max) })}
        </span>
      </figcaption>
      <div className="flex h-40 items-stretch gap-0.5 border-b border-border" aria-hidden onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => (
          <div
            key={d.start}
            className="flex min-w-0 flex-1 cursor-default items-end justify-center"
            onMouseEnter={() => setActive(i)}
            onClick={() => setActive(i)}
          >
            <div
              className={cn('w-full max-w-6 rounded-t bg-primary transition-opacity', active !== null && active !== i && 'opacity-50')}
              style={{ height: `${(d.received / max) * 100}%`, minHeight: d.received > 0 ? 2 : 0 }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground" aria-hidden>
        <span>{date(days[0].start)}</span>
        <span>{date(days[days.length - 1].start)}</span>
      </div>
      <table className="sr-only">
        <caption>{t('daily')}</caption>
        <thead>
          <tr>
            <th>{t('date')}</th>
            <th>{t('received')}</th>
            <th>{t('replied')}</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.start}>
              <td>{date(d.start)}</td>
              <td>{d.received}</td>
              <td>{d.replied}</td>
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
  const [range, setRange] = useState<(typeof RANGES)[number]>(7);
  const [loaded, setLoaded] = useState<{ range: number; stats: Stats } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stale = false;
    (async () => {
      const url = `/api/bots/${encodeURIComponent(botId)}/stats?since=${dayStart(range - 1)}`;
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (stale) return;
      if (res?.ok) {
        setLoaded({ range, stats: data });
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
  const replied = sum('replied');
  const tiles = stats
    ? [
        { key: 'received', value: received },
        { key: 'chatters', value: stats.chatters.active, note: t('newChatters', { count: format.number(stats.chatters.new) }) },
        {
          key: 'replied',
          value: replied,
          note: received ? t('share', { value: format.number(replied / received, { style: 'percent' }) }) : undefined,
        },
        { key: 'ai', value: sum('ai') },
        { key: 'failed', value: sum('failed') },
      ]
    : [];

  return (
    <Card>
      <CardContent className="space-y-6 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
          <Tabs value={String(range)} onValueChange={(v) => setRange(v === '30' ? 30 : 7)}>
            <TabsList>
              {RANGES.map((n) => (
                <TabsTrigger key={n} value={String(n)}>
                  {t('range', { days: n })}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {loaded && !error ? (
          <>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
              {tiles.map(({ key, value, note }) => (
                <div key={key}>
                  <dt className="text-xs text-muted-foreground">{t(key)}</dt>
                  <dd className="text-2xl font-semibold">{format.number(value)}</dd>
                  {note ? <dd className="text-xs text-muted-foreground">{note}</dd> : null}
                </div>
              ))}
            </dl>
            {received > 0 ? (
              <DailyChart
                days={Array.from({ length: loaded.range }, (_, i) => {
                  const start = dayStart(loaded.range - 1 - i);
                  const end = dayStart(loaded.range - 2 - i);
                  return { start, received: sum('received', start, end), replied: sum('replied', start, end) };
                })}
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">{t('empty')}</p>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
