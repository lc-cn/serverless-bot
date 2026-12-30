'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { ShortTime } from '@/components/ui/short-time';
import { Switch } from '@/components/ui/switch';
import type { FailedReport, ReportTarget } from '@/lib/billing/reports';
import { sendJson } from '@/lib/http/send-json';

export interface ReportsView {
  /** 服务器上有没有配置密钥 */
  ready: Record<ReportTarget, boolean>;
  failed: FailedReport[];
}

/** OneAd 那边还没设置好，与 postback.ts 一致 */
const NOT_SET_UP = ['rule_disabled_or_zero', 'site_disabled', 'campaign_disabled'];

const NAME = { onead: 'OneAd', onetrack: 'OneTrack' } as const;

export function ReportsCard({ view, on, onChange }: { view: ReportsView; on: Record<ReportTarget, boolean>; onChange: (next: Partial<Record<ReportTarget, boolean>>) => void }) {
  const t = useTranslations('BillingSettingsPage.reports');
  const [failed, setFailed] = useState(view.failed);
  const [busy, setBusy] = useState(false);

  const act = async (id: string, action: 'retry' | 'drop') => {
    setBusy(true);
    const next = await sendJson<{ failed: FailedReport[] }>('/api/admin/billing/deliveries', 'POST', { id, action }, t('retryFailed'));
    setBusy(false);
    if (next) setFailed(next.failed);
  };

  const why = (r: FailedReport) => {
    if (NOT_SET_UP.includes(r.result)) return t('noRule');
    return t('rejected', { result: r.result });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {(['onead', 'onetrack'] as const).map((target) => (
          <div key={target} className="flex items-center justify-between gap-4">
            <Label htmlFor={`report-${target}`} className="min-w-0">
              <span className="block">{t(target)}</span>
              <span className="block text-xs font-normal text-muted-foreground">{t(view.ready[target] ? `${target}Hint` : 'notReady')}</span>
            </Label>
            <Switch
              id={`report-${target}`}
              checked={on[target]}
              disabled={!view.ready[target] && !on[target]}
              onCheckedChange={(value) => onChange({ [target]: value })}
            />
          </div>
        ))}
        {failed.length > 0 ? (
          <div className="space-y-2">
            <Alert>
              <AlertDescription>{t('failed')}</AlertDescription>
            </Alert>
            <ul className="divide-y divide-border rounded-md border">
              {failed.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="break-all">
                      {NAME[r.target]} · {t(`kind.${r.kind}`)}
                      {r.orderId ? ` · ${r.orderId}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <ShortTime value={r.at} /> · {why(r)}
                    </p>
                  </div>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void act(r.id, 'drop')}>
                    {t('drop')}
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void act(r.id, 'retry')}>
                    {t('retry')}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
