'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { getJson, reason } from '@/lib/http/get-json';
import type { RunLogEntry } from '@/lib/kv/run-log';
import { RunLogList } from './run-log-list';

/** 最近收到的消息和处理结果 */
export function RunLog({ query }: { query: string }) {
  const t = useTranslations('BotHomeClient');
  const [entries, setEntries] = useState<RunLogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getJson<{ logs: RunLogEntry[] }>(`/api/logs/events?${query}&limit=50`, t('loadFailed'));
      setEntries(data.logs);
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [query, t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t('logHint')}</p>
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={load}>
            {t('refresh')}
          </Button>
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        ) : null}
        {entries ? <RunLogList entries={entries} /> : null}
      </CardContent>
    </Card>
  );
}
