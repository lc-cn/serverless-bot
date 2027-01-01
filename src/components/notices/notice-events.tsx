'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';
import { RECEIVED } from './use-hook-events';
import type { NoticeItem } from '@/lib/notices/settings';

type Event = { id: string; at: number; more: number; items: NoticeItem[] };

/** 最近收到的内容：消息里放不下的，在这里能看全 */
export function NoticeEvents({ noticeId }: { noticeId: string }) {
  const t = useTranslations('Notices.events');
  const ui = useTranslations('Ui');
  const s = useTranslations('Dashboard.schedule');
  const [events, setEvents] = useState<Event[] | null>(null);
  const [error, setError] = useState('');
  const [clearing, setClearing] = useState(false);

  const load = useCallback(async () => {
    setError('');
    const res = await fetch(`/api/notices/${noticeId}/events`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) setEvents(data?.events ?? []);
    else setError(errorText(data, ui('loadFailed')));
  }, [noticeId, ui]);

  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener(RECEIVED, again);
    return () => window.removeEventListener(RECEIVED, again);
  }, [load]);

  const clear = async () => {
    setClearing(false);
    if (await sendJson(`/api/notices/${noticeId}/events`, 'DELETE', {}, ui('deleteFailed'))) await load();
  };

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{t('title')}</CardTitle>
        <div className="flex gap-2">
          {events?.length ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setClearing(true)}>
              {t('clear')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={load}>
            {s('refresh')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {events?.length === 0 ? <p className="text-sm text-muted-foreground">{t('empty')}</p> : null}
        <ul className="divide-y divide-border">
          {events?.map((event) => (
            <li key={event.id} className="space-y-2 py-3 text-sm first:pt-0 last:pb-0">
              <p className="text-xs text-muted-foreground">
                <LocalTime value={event.at} />
              </p>
              {event.items.map((item, i) => (
                <div key={i} className="min-w-0 space-y-0.5 break-words">
                  {item.url ? (
                    <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" className="font-medium text-brand underline underline-offset-4">
                      {item.title || item.url}
                    </a>
                  ) : (
                    <p className="font-medium">{item.title}</p>
                  )}
                  {item.lines?.map((line, j) => (
                    <p key={j} className="text-muted-foreground">
                      {line.label ? `${line.label}${s('colon')}` : ''}
                      {line.value}
                    </p>
                  ))}
                </div>
              ))}
              {event.more ? <p className="text-xs text-muted-foreground">{t('more', { count: event.more })}</p> : null}
            </li>
          ))}
        </ul>
        {events?.length ? <p className="text-xs text-muted-foreground">{t('keep')}</p> : null}
      </CardContent>
      <Overlay isOpen={clearing} onClose={() => setClearing(false)} title={t('clear')}>
        <div className="space-y-5">
          <p className="text-sm">{t('clearText')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setClearing(false)}>
              {ui('cancel')}
            </Button>
            <Button type="button" variant="destructive" onClick={() => void clear()}>
              {t('clear')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
