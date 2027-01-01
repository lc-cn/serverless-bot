'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { errorText } from '@/lib/http/api-wire-error';
import type { TargetState } from '@/lib/notices/outbox';
import { cn } from '@/lib/shared/utils';
import type { ScheduledTaskRun } from '@/types';
import { RunError } from './run-error';

const VARIANT: Record<ScheduledTaskRun['outcome'], 'success' | 'destructive' | 'warning' | 'secondary'> = { ok: 'success', error: 'destructive', partial: 'destructive', unsure: 'warning', late: 'destructive', skipped: 'secondary', running: 'secondary' };
type Run = ScheduledTaskRun & { targets?: { name: string; state: TargetState; error: string | null }[] };

export function ScheduleRuns({ taskId, zone }: { taskId: string; zone: string }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const [runs, setRuns] = useState<Run[] | null>(null);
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
                <Badge variant={VARIANT[run.outcome] ?? 'secondary'}>{t(`outcome.${run.outcome}`)}</Badge>
                <LocalTime value={run.startedAt} seconds zone={zone} />
              </div>
              {run.targets?.length && run.outcome !== 'ok' && run.outcome !== 'skipped' ? (
                <ul className="space-y-0.5 text-muted-foreground">
                  {run.targets.map((x, i) => (
                    <li key={i} className="break-words">
                      {x.name}
                      {t('colon')}
                      {t(`target.${x.state}`)}
                      {x.error && (x.state === 'failed' || x.state === 'todo') ? <RunError error={x.error} prefix={t('comma')} /> : null}
                    </li>
                  ))}
                </ul>
              ) : run.errorMessage ? (
                <p className={cn('break-words', run.outcome === 'skipped' ? 'text-muted-foreground' : 'text-destructive')}>
                  <RunError error={run.errorMessage} />
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
