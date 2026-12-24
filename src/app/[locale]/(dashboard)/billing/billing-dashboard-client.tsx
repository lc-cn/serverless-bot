'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, CreditCard, ExternalLink, Loader2, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { formatUsd } from '@/lib/billing/format-usd';

interface BillingSummary {
  billingMonth: string;
  accessHubEnabled: boolean;
  profilehubLinked: boolean;
  plan: {
    paid: boolean;
    tierName: string;
    expiresAt: number | null;
    monthlyTokens: number;
    monthlyCreditUsdMicros: number;
    limits: Record<string, number>;
  };
  resourceCounts: { bots: number; flows: number; scheduledTasks: number };
  aiUsage: {
    tokens: number;
    costUsdMicros: number;
    requestCount: number;
    totalInputTokens: number;
    totalOutputTokens: number;
  };
  models: { id: string; displayName: string; description: string; accessible: boolean }[];
  purchaseUrl: string | null;
  ledger: {
    id: string;
    source: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    latencyMs: number;
    status: string;
    createdAt: number;
  }[];
}

function Meter({ label, used, total, text }: { label: string; used: number; total: number; text: string }) {
  const percent = Math.min(100, (used / total) * 100);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">{text}</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
        <div className={`h-full ${percent >= 90 ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function BillingDashboardClient() {
  const t = useTranslations('UserBilling');
  const locale = useLocale();
  const [data, setData] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/billing/summary')
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!data) return <p role="alert" className="text-sm text-destructive">{t('loadFailed')}</p>;

  const { plan, aiUsage, resourceCounts } = data;
  const n = (value: number) => value.toLocaleString(locale);
  const max = (key: string) => (plan.limits[key] ? n(plan.limits[key]) : t('unlimited'));
  const usable = data.models.filter((m) => m.accessible);
  const limits = [
    [t('bots'), `${n(resourceCounts.bots)} / ${max('maxBotsPerUser')}`],
    [t('flows'), `${n(resourceCounts.flows)} / ${max('maxFlowsPerUser')}`],
    [t('scheduledTasks'), `${n(resourceCounts.scheduledTasks)} / ${max('maxScheduledTasksPerUser')}`],
    [t('aiPerMinute'), max('aiRequestsPerMinutePerUser')],
  ];
  const totals = [
    [t('requests'), aiUsage.requestCount],
    [t('inputTokens'), aiUsage.totalInputTokens],
    [t('outputTokens'), aiUsage.totalOutputTokens],
  ] as const;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {data.accessHubEnabled && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" asChild>
              <Link href="/pricing">{t('viewPlans')}</Link>
            </Button>
            {data.purchaseUrl && data.profilehubLinked && (
              <Button asChild>
                <a href={data.purchaseUrl} target="_blank" rel="noopener noreferrer">
                  <CreditCard className="mr-1.5 size-4" />
                  {t(plan.paid ? 'renew' : 'buy')}
                  <ExternalLink className="ml-1.5 size-3.5" />
                </a>
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>{t('planTitle')}</span>
              <Badge variant={plan.paid ? 'default' : 'secondary'}>{plan.paid ? plan.tierName : t('free')}</Badge>
            </CardTitle>
            {plan.expiresAt !== null && (
              <CardDescription>
                {t(plan.paid ? 'expiresAt' : 'expiredAt', { date: new Date(plan.expiresAt).toLocaleString(locale) })}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <dl className="space-y-2">
              {limits.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {!data.profilehubLinked && data.accessHubEnabled && (
              <p className="text-muted-foreground">
                {t.rich('linkFirst', {
                  link: (chunks) => (
                    <Link href="/profile" className="text-primary underline-offset-4 hover:underline">
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('aiTitle', { month: data.billingMonth })}</CardTitle>
            <CardDescription>
              {t(data.models.length === 0 ? 'aiOff' : usable.length === 0 ? 'aiNotIncluded' : 'aiDesc')}
            </CardDescription>
          </CardHeader>
          {usable.length > 0 && (
            <CardContent className="space-y-4">
              <Meter
                label={t('used')}
                used={aiUsage.tokens}
                total={plan.monthlyTokens}
                text={`${n(aiUsage.tokens)} / ${n(plan.monthlyTokens)} token`}
              />
              {plan.monthlyCreditUsdMicros > 0 && (
                <Meter
                  label={t('usedCost')}
                  used={aiUsage.costUsdMicros}
                  total={plan.monthlyCreditUsdMicros}
                  text={`${formatUsd(aiUsage.costUsdMicros)} / ${formatUsd(plan.monthlyCreditUsdMicros)}`}
                />
              )}
              <dl className="grid grid-cols-3 gap-2 text-center text-xs">
                {totals.map(([label, value]) => (
                  <div key={label} className="rounded-md border p-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{n(value)}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          )}
        </Card>
      </div>

      {usable.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('modelsTitle')}</CardTitle>
            <CardDescription>{t('modelsDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            {usable.map((m) => (
              <div key={m.id} className="space-y-1.5 rounded-lg border p-3">
                <p className="text-sm font-medium">{m.displayName}</p>
                {m.description && <p className="text-xs text-muted-foreground">{m.description}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('ledgerTitle')}</CardTitle>
          <CardDescription>{t('ledgerDesc')}</CardDescription>
        </CardHeader>
        <CardContent>
          {data.ledger.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t('ledgerEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-4">{t('time')}</th>
                    <th className="py-2 pr-4">{t('model')}</th>
                    <th className="py-2 pr-4">{t('source')}</th>
                    <th className="py-2 pr-4 text-right">{t('tokens')}</th>
                    <th className="py-2 pr-4 text-right">{t('latency')}</th>
                    <th className="py-2 text-right">{t('status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.ledger.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 pr-4 text-xs text-muted-foreground">
                        {new Date(row.createdAt).toLocaleString(locale)}
                      </td>
                      <td className="py-2 pr-4 text-xs">{row.modelId}</td>
                      <td className="py-2 pr-4">
                        <Badge variant={row.source === 'managed' ? 'default' : 'outline'}>
                          {t(row.source === 'managed' ? 'sourceBuiltIn' : 'sourceOwn')}
                        </Badge>
                      </td>
                      <td className="py-2 pr-4 text-right text-xs tabular-nums">
                        {n(row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens)} / {n(row.outputTokens)}
                      </td>
                      <td className="py-2 pr-4 text-right text-xs tabular-nums text-muted-foreground">
                        {t('seconds', { value: (row.latencyMs / 1000).toFixed(1) })}
                      </td>
                      <td className="py-2 text-right">
                        {row.status === 'ok' ? (
                          <CheckCircle2 className="inline size-4 text-primary" aria-label={t('ok')} />
                        ) : (
                          <XCircle className="inline size-4 text-destructive" aria-label={t('failed')} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
