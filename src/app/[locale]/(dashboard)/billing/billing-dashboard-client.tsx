'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bot, CalendarClock, Gauge, Workflow } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorAlert, LoadingBlock, PageHeader, ProgressMeter, StatCard, StatGrid } from '@/components/ui/page';
import { ShortTime } from '@/components/ui/short-time';
import { Link } from '@/i18n/navigation';
import { formatCents } from '@/lib/billing/format-cents';
import type { BuyerOrderStatus } from '@/lib/billing/orders/store';
import { formatUsd } from '@/lib/billing/format-usd';

interface BillingSummary {
  billingMonth: string;
  paidPlanEnabled: boolean;
  profilehubLinked: boolean;
  purchasable: boolean;
  orders: { id: string; status: BuyerOrderStatus; months: number; cents: number; refundedCents: number | null; currency: string; gifted: boolean; at: number }[];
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
  ownUsage: { requestCount: number; totalInputTokens: number; totalOutputTokens: number } | null;
  models: { id: string; displayName: string; description: string; accessible: boolean }[];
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

type Row = BillingSummary['ledger'][number];

function Meter({ label, used, total, text }: { label: string; used: number; total: number; text: string }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">{text}</span>
      </div>
      <ProgressMeter value={used} max={total} tone={used / total >= 0.9 ? 'danger' : 'primary'} label={label} />
    </div>
  );
}

function Ledger({ rows }: { rows: Row[] }) {
  const t = useTranslations('UserBilling');
  const locale = useLocale();
  const n = (value: number) => value.toLocaleString(locale);
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm">
          <span className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2">
            <span className="min-w-0 truncate font-medium">{row.modelId}</span>
            <Badge variant={row.source === 'managed' ? 'default' : 'outline'}>{t(row.source === 'managed' ? 'sourceBuiltIn' : 'sourceOwn')}</Badge>
            {row.status === 'ok' ? null : <Badge variant="destructive">{t('failed')}</Badge>}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground sm:w-64 sm:text-right">
            {t('tokensOf', { input: n(row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens), output: n(row.outputTokens) })}
          </span>
          <ShortTime value={row.createdAt} className="ml-auto text-xs tabular-nums text-muted-foreground sm:w-24 sm:text-right" />
        </li>
      ))}
    </ul>
  );
}

export function BillingDashboardClient({ children }: { /** 放在标题下面的提醒 */ children?: ReactNode }) {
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

  if (!data) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('titlePlain')} description={t('description')} />
        {children}
        {loading ? (
          <Card className="p-5">
            <LoadingBlock label={t('loading')} lines={6} />
          </Card>
        ) : (
          <ErrorAlert error={t('loadFailed')} />
        )}
      </div>
    );
  }

  const { plan, aiUsage, resourceCounts } = data;
  const n = (value: number) => value.toLocaleString(locale);
  const answers = aiUsage.requestCount + (data.ownUsage?.requestCount ?? 0);
  const tokens = [aiUsage, data.ownUsage].reduce((sum, x) => sum + (x ? x.totalInputTokens + x.totalOutputTokens : 0), 0);
  const usable = data.models.filter((m) => m.accessible);
  const counts = [
    { label: t('bots'), icon: Bot, used: resourceCounts.bots, max: plan.limits.maxBotsPerUser },
    { label: t('flows'), icon: Workflow, used: resourceCounts.flows, max: plan.limits.maxFlowsPerUser },
    { label: t('scheduledTasks'), icon: CalendarClock, used: resourceCounts.scheduledTasks, max: plan.limits.maxScheduledTasksPerUser },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t(data.paidPlanEnabled ? 'title' : 'titlePlain')}
        description={t('description')}
        actions={
          data.paidPlanEnabled ? (
            <Button variant={data.purchasable ? 'default' : 'outline'} asChild>
              <Link
                href="/pricing"
                data-onetrack-event="cta_click"
                data-onetrack-props={JSON.stringify({ cta_id: 'billing_view_plans', section: 'billing', target: '/pricing' })}
              >
                {t(!data.purchasable ? 'viewPlans' : plan.paid ? 'renew' : 'buy')}
              </Link>
            </Button>
          ) : undefined
        }
      />

      {children}

      {data.paidPlanEnabled ? (
        <Card className="flex flex-row flex-wrap items-center gap-x-3 gap-y-2 p-4 text-sm">
          <span className="text-muted-foreground">{t('planTitle')}</span>
          <Badge variant={plan.paid ? 'default' : 'secondary'}>{plan.paid ? plan.tierName : t('free')}</Badge>
          {plan.expiresAt !== null ? (
            <span className="text-muted-foreground">
              {t(plan.paid ? 'expiresAt' : 'expiredAt', { date: new Date(plan.expiresAt).toLocaleString(locale) })}
            </span>
          ) : null}
          {data.purchasable && !data.profilehubLinked ? (
            <span className="text-muted-foreground">
              {t.rich('linkFirst', {
                link: (chunks) => (
                  <Link href="/profile" className="text-brand underline-offset-4 hover:underline">
                    {chunks}
                  </Link>
                ),
              })}
            </span>
          ) : null}
        </Card>
      ) : null}

      <StatGrid label={t('limits')}>
        {counts.map(({ label, icon: Icon, used, max }) => (
          <StatCard
            key={label}
            icon={<Icon aria-hidden />}
            label={label}
            value={n(used)}
            sub={max ? t('ofLimit', { max: n(max) }) : t('unlimited')}
            footer={max ? <ProgressMeter value={used} max={max} tone={used >= max ? 'warning' : 'primary'} label={label} /> : undefined}
          />
        ))}
        <StatCard icon={<Gauge aria-hidden />} label={t('requests')} value={n(answers)} sub={t('thisMonthTokens', { value: n(tokens) })} />
      </StatGrid>

      {usable.length > 0 ? (
        <Card className="gap-5 p-5">
          <div>
            <h2 className="text-base font-semibold">{t('aiTitle', { month: data.billingMonth })}</h2>
            <p className="text-sm text-muted-foreground">{t('aiDesc')}</p>
          </div>
          <Meter
            label={t('used')}
            used={aiUsage.tokens}
            total={plan.monthlyTokens}
            text={`${n(aiUsage.tokens)} / ${n(plan.monthlyTokens)} token`}
          />
          {plan.monthlyCreditUsdMicros > 0 ? (
            <Meter
              label={t('usedCost')}
              used={aiUsage.costUsdMicros}
              total={plan.monthlyCreditUsdMicros}
              text={`${formatUsd(aiUsage.costUsdMicros)} / ${formatUsd(plan.monthlyCreditUsdMicros)}`}
            />
          ) : null}
          <p className="text-sm text-muted-foreground">{t('modelsAre', { names: usable.map((m) => m.displayName).join('、') })}</p>
        </Card>
      ) : null}

      {data.orders.length > 0 ? (
        <Card className="gap-1 p-5">
          <h2 className="text-base font-semibold">{t('ordersTitle')}</h2>
          <ul className="divide-y divide-border">
            {data.orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm">
                <span className="flex flex-1 items-center gap-2">
                  {t('orderMonths', { count: o.months })}
                  <Badge variant={o.status === 'paid' ? 'default' : 'secondary'}>
                    {t(`orderStatus.${o.gifted ? (o.status === 'paid' ? 'gifted' : 'takenBack') : o.status}`)}
                  </Badge>
                </span>
                {o.gifted ? null : <span className="break-all text-xs text-muted-foreground">{t('orderNo', { id: o.id })}</span>}
                {o.gifted ? null : (
                  <span className="tabular-nums">
                    {formatCents(o.cents, locale, o.currency)}
                    {o.refundedCents ? ` · ${t('refunded', { amount: formatCents(o.refundedCents, locale, o.currency) })}` : ''}
                  </span>
                )}
                <ShortTime value={o.at} className="text-xs tabular-nums text-muted-foreground" />
                {o.status === 'pending' ? (
                  <Link href={`/billing/orders/${o.id}`} className="text-brand underline-offset-4 hover:underline">
                    {t('continuePaying')}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card className="gap-1 p-5">
        <h2 className="text-base font-semibold">{t('ledgerTitle')}</h2>
        {data.ledger.length === 0 ? (
          <EmptyState illustration="record" title={t('ledgerEmpty')} description={t('ledgerEmptyHint')} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t('ledgerDesc')}</p>
            <Ledger rows={data.ledger} />
          </>
        )}
      </Card>
    </div>
  );
}
