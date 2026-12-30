'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CircleCheck, Clock, ExternalLink, Loader2, ReceiptText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { formatCents } from '@/lib/billing/format-cents';
import type { BuyerOrderStatus } from '@/lib/billing/orders/store';
import { getJson } from '@/lib/http/get-json';

interface State {
  status: BuyerOrderStatus;
  months: number;
  expiresAt: number | null;
}

const POLL_MS = 4000;
/** 页面开着不管时不一直查 */
const POLL_LIMIT = 450;

export function OrderStatusCard({ id, cents, currency, checkoutUrl, initial }: { id: string; cents: number; currency: string; checkoutUrl: string | null; initial: State }) {
  const t = useTranslations('OrderPage');
  const locale = useLocale();
  const [state, setState] = useState(initial);
  const [opened, setOpened] = useState(false);
  const waiting = checkoutUrl !== null && (state.status === 'pending' || state.status === 'closed');

  useEffect(() => {
    if (!waiting) return;
    let left = POLL_LIMIT;
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (--left <= 0) clearInterval(timer);
      // 偶尔读不到没关系，下次再查
      getJson<State>(`/api/billing/orders/${id}`, '').then(setState, () => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [id, waiting]);

  const view = waiting ? 'waiting' : state.status === 'pending' ? 'closed' : state.status;
  const Icon = view === 'paid' ? CircleCheck : view === 'waiting' || view === 'review' ? Clock : ReceiptText;
  const date = state.expiresAt && new Date(state.expiresAt).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader title={t('title')} />
      <Card className="gap-5 p-6">
        <div className="flex items-start gap-3" role="status">
          <Icon className={view === 'paid' ? 'mt-0.5 size-6 shrink-0 text-primary' : 'mt-0.5 size-6 shrink-0 text-muted-foreground'} aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="text-lg font-semibold">{t(`${view}.title`)}</p>
            <p className="text-sm text-muted-foreground">{view === 'paid' && date ? t('paid.until', { date }) : t(`${view}.desc`)}</p>
          </div>
        </div>
        <dl className="flex justify-between border-t pt-4 text-sm">
          <dt className="text-muted-foreground">{t('months', { count: state.months })}</dt>
          <dd className="font-semibold tabular-nums">{formatCents(cents, locale, currency)}</dd>
        </dl>
        {waiting ? (
          <>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>{t('keepRemark')}</li>
              <li>{t('sameAmount', { amount: formatCents(cents, locale, currency) })}</li>
            </ul>
            <Button asChild onClick={() => setOpened(true)}>
              <a href={checkoutUrl!} target="_blank" rel="noopener noreferrer">
                {t(opened ? 'payAgain' : 'pay')}
                <ExternalLink aria-hidden />
              </a>
            </Button>
            {opened ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t('checking')}
              </p>
            ) : null}
          </>
        ) : (
          <Button variant="outline" asChild>
            <Link href={view === 'closed' ? '/pricing' : '/billing'}>{t(view === 'closed' ? 'buyAgain' : 'back')}</Link>
          </Button>
        )}
      </Card>
    </div>
  );
}
