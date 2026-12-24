'use client';

import { useCallback, useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { errorText } from '@/lib/http/api-wire-error';
import type { ScheduledTaskRun } from '@/types';

const VARIANT = { ok: 'success', error: 'destructive' } as const;

export function ScheduleRuns({ taskId }: { taskId: string }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const format = useFormatter();
  const [runs, setRuns] = useState<ScheduledTaskRun[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    const res = await fetch(`/api/scheduled-tasks/${taskId}/runs?limit=40`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) setRuns(data?.runs ?? []);
    else setError(errorText(data, ui('loadFailed')));
  }, [taskId, ui]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">{t('runs')}</CardTitle>
        <Button type="button" variant="outline" size="sm" onClick={load}>
          {t('refresh')}
        </Button>
      </CardHeader>
      <CardContent>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {runs?.length === 0 ? <p className="text-sm text-muted-foreground">{t('noRuns')}</p> : null}
        <ul className="divide-y divide-border">
          {runs?.map((run) => (
            <li key={run.id} className="space-y-1 py-3 text-sm first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={VARIANT[run.outcome as keyof typeof VARIANT] ?? 'secondary'}>
                  {run.outcome === 'ok' ? t('outcomeOk') : run.outcome === 'error' ? t('outcomeError') : t('outcomeOther')}
                </Badge>
                <span>{format.dateTime(run.startedAt, { dateStyle: 'short', timeStyle: 'medium' })}</span>
              </div>
              {run.errorMessage ? <p className="break-words text-destructive">{run.errorMessage}</p> : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
