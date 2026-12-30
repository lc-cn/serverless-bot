'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Gift, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { EmptyState, ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Segmented } from '@/components/ui/segmented';
import { ShortTime } from '@/components/ui/short-time';
import { Textarea } from '@/components/ui/textarea';
import { formatCents, parseYuan } from '@/lib/billing/format-cents';
import type { OrderListItem } from '@/lib/billing/orders/admin';
import type { OrderStatus } from '@/lib/billing/orders/store';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { generateId } from '@/lib/shared/utils';

const FILTERS = ['all', 'paid', 'review', 'refunded'] as const;
type Filter = (typeof FILTERS)[number];

const TONE: Record<OrderStatus, 'default' | 'secondary' | 'outline' | 'destructive'> = {
  pending: 'outline',
  paid: 'default',
  review: 'destructive',
  refunded: 'secondary',
  closed: 'outline',
};

/** 付了款但没有开通的，可以重新处理 */
const ignored = (o: OrderListItem) => o.status === 'closed' && o.tradeNo !== null;

interface Page {
  orders: OrderListItem[];
  more: boolean;
}

export function OrdersPanel() {
  const t = useTranslations('BillingOrders');
  const locale = useLocale();
  const [filter, setFilter] = useState<Filter>('all');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [gifting, setGifting] = useState(false);
  const [reviewing, setReviewing] = useState<OrderListItem | null>(null);
  const [refunding, setRefunding] = useState<OrderListItem | null>(null);

  useEffect(() => {
    let stale = false;
    const params = new URLSearchParams({ q, page: String(page), ...(filter === 'all' ? {} : { status: filter }) });
    getJson<Page>(`/api/admin/billing/orders?${params}`, t('loadFailed')).then(
      (next) => {
        if (stale) return;
        setData(next);
        setError('');
      },
      (e) => !stale && setError(reason(e, t('loadFailed'))),
    );
    return () => {
      stale = true;
    };
  }, [q, page, filter, version, t]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label={t('filter')}
          options={FILTERS.map((value) => ({ value, label: t(value === 'all' ? 'all' : `status.${value}`) }))}
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(0);
          }}
        />
        <form
          className="min-w-48 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(input);
            setPage(0);
          }}
        >
          <Input type="search" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('search')} aria-label={t('search')} maxLength={200} />
        </form>
        <Button type="button" variant="outline" onClick={() => setGifting(true)}>
          <Gift aria-hidden />
          {t('gift')}
        </Button>
      </div>

      {error ? <ErrorAlert error={error} /> : null}
      {!data && !error ? <LoadingBlock label={t('loading')} lines={5} /> : null}
      {data ? (
        <Card className="gap-0 p-0">
          {data.orders.length === 0 ? (
            <EmptyState illustration="record" title={t(q || filter !== 'all' ? 'noMatch' : 'empty')} description={t('emptyHint')} />
          ) : (
            <ul className="divide-y divide-border">
              {data.orders.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm">
                  <div className="min-w-0 flex-1 basis-56 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <span className="min-w-0 truncate">{o.userName ?? t('unknownBuyer')}</span>
                      <Badge variant={TONE[o.status]}>{t(o.channel === 'manual' ? (o.status === 'paid' ? 'gifted' : 'takenBack') : ignored(o) ? 'notGranted' : `status.${o.status}`)}</Badge>
                    </p>
                    <p className="truncate text-muted-foreground">{o.userEmail ?? o.subject ?? ''}</p>
                    {o.note ? <p className="break-words text-xs text-muted-foreground">{o.note}</p> : null}
                    {o.rewarded && o.status === 'refunded' ? <p className="text-xs text-warning">{t('rejectReward', { id: o.id })}</p> : null}
                  </div>
                  <div className="space-y-1 sm:text-right">
                    <p className="tabular-nums">
                      {t('months', { count: o.months })} · {o.channel === 'manual' ? t('free') : formatCents(o.paidCents ?? o.amountCents, locale, o.currency)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <ShortTime value={o.paidAt ?? o.createdAt} />
                      {o.refundedCents ? ` · ${t('refundedAmount', { amount: formatCents(o.refundedCents, locale, o.currency) })}` : ''}
                      {o.keptMonths ? ` · ${t('kept', { count: o.keptMonths })}` : ''}
                    </p>
                  </div>
                  {o.status === 'review' || ignored(o) ? (
                    <Button type="button" size="sm" variant={ignored(o) ? 'outline' : 'default'} onClick={() => setReviewing(o)}>
                      {t('handle')}
                    </Button>
                  ) : null}
                  {o.status === 'paid' ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setRefunding(o)}>
                      {t(o.channel === 'manual' ? 'takeBack' : 'markRefunded')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
      {data && (page > 0 || data.more) ? (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
            {t('previous')}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={!data.more} onClick={() => setPage(page + 1)}>
            {t('next')}
          </Button>
        </div>
      ) : null}

      <Overlay isOpen={gifting} onClose={() => setGifting(false)} title={t('gift')}>
        {gifting ? (
          <GiftForm
            onDone={() => {
              setGifting(false);
              reload();
            }}
          />
        ) : null}
      </Overlay>
      <Overlay isOpen={reviewing !== null} onClose={() => setReviewing(null)} title={t('handle')}>
        {reviewing ? (
          <ReviewForm
            order={reviewing}
            onDone={() => {
              setReviewing(null);
              reload();
            }}
          />
        ) : null}
      </Overlay>
      <Overlay isOpen={refunding !== null} onClose={() => setRefunding(null)} title={t(refunding?.channel === 'manual' ? 'takeBack' : 'markRefunded')}>
        {refunding ? (
          <RefundForm
            order={refunding}
            onDone={() => {
              setRefunding(null);
              reload();
            }}
          />
        ) : null}
      </Overlay>
    </div>
  );
}

function GiftForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations('BillingOrders');
  const [plan, setPlan] = useState<{ code: string; name: string } | null>(null);
  const [email, setEmail] = useState('');
  const [months, setMonths] = useState('1');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // 同一次填写重复提交，只会送一次
  const [requestId] = useState(generateId);

  useEffect(() => {
    getJson<{ settings: { tiers: { code: string; name: string }[] } }>('/api/admin/billing', t('loadFailed')).then(
      ({ settings }) => setPlan(settings.tiers[0]),
      (e) => toast.error(reason(e, t('loadFailed'))),
    );
  }, [t]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plan) return;
    setBusy(true);
    const ok = await sendJson('/api/admin/billing/orders', 'POST', { email, planCode: plan.code, months: Number(months), reason: note, requestId }, t('failed'));
    setBusy(false);
    if (!ok) return;
    toast.success(t('giftDone'));
    onDone();
  };

  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      <p className="text-sm text-muted-foreground">{t('giftDesc', { plan: plan?.name ?? '' })}</p>
      <div className="space-y-2">
        <Label htmlFor="gift-email">{t('email')}</Label>
        <Input id="gift-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="gift-months">{t('monthsLabel')}</Label>
        <Input id="gift-months" type="number" required min={1} max={36} value={months} onChange={(e) => setMonths(e.target.value)} />
      </div>
      <Note id="gift-note" value={note} onChange={setNote} />
      <Submit busy={busy || !plan} label={t('gift')} />
    </form>
  );
}

function ReviewForm({ order, onDone }: { order: OrderListItem; onDone: () => void }) {
  const t = useTranslations('BillingOrders');
  const locale = useLocale();
  const [email, setEmail] = useState(order.userEmail ?? '');
  const [months, setMonths] = useState(String(order.months));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (ignore: boolean) => {
    setBusy(true);
    const body = { email: ignore ? '' : email, months: ignore ? order.months : Number(months), reason: note };
    const ok = await sendJson(`/api/admin/billing/orders/${order.id}/review`, 'POST', body, t('failed'));
    setBusy(false);
    if (!ok) return;
    toast.success(t(ignore ? 'ignored' : 'reviewDone'));
    onDone();
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(order.subject ? 'reviewAmount' : 'reviewBuyer', {
          paid: formatCents(order.paidCents ?? 0, locale, order.currency),
          due: formatCents(order.amountCents, locale, order.currency),
        })}
      </p>
      <p className="break-all text-sm">{t('tradeNo', { no: order.tradeNo ?? '' })}</p>
      <div className="space-y-2">
        <Label htmlFor="review-email">{t('email')}</Label>
        <Input id="review-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="review-months">{t('monthsLabel')}</Label>
        <Input id="review-months" type="number" required min={1} max={1200} value={months} onChange={(e) => setMonths(e.target.value)} />
      </div>
      <Note id="review-note" value={note} onChange={setNote} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy || !note.trim()} onClick={() => void save(true)}>
          {t('ignore')}
        </Button>
        <Button type="submit" disabled={busy || !email.trim()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('grant')}
        </Button>
      </div>
    </form>
  );
}

function RefundForm({ order, onDone }: { order: OrderListItem; onDone: () => void }) {
  const t = useTranslations('BillingOrders');
  const locale = useLocale();
  const manual = order.channel === 'manual';
  const paid = order.paidCents ?? 0;
  const [amount, setAmount] = useState(String(paid / 100));
  const [keep, setKeep] = useState('0');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const cents = manual ? 0 : parseYuan(amount);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cents === null) return;
    setBusy(true);
    const ok = await sendJson(`/api/admin/billing/orders/${order.id}/refund`, 'POST', { cents, keepMonths: Number(keep), reason: note }, t('failed'));
    setBusy(false);
    if (!ok) return;
    toast.success(t('refundDone'));
    onDone();
  };

  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      <p className="text-sm text-muted-foreground">{t(manual ? 'takeBackDesc' : 'refundDesc')}</p>
      {order.rewarded ? <p className="text-sm">{t('rejectReward', { id: order.id })}</p> : null}
      {manual ? null : (
        <div className="space-y-2">
          <Label htmlFor="refund-amount">{t('refundAmount')}</Label>
          <Input id="refund-amount" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby="refund-amount-hint" />
          <p id="refund-amount-hint" className="text-xs text-muted-foreground">
            {t('refundAmountHint', { paid: formatCents(paid, locale, order.currency) })}
          </p>
        </div>
      )}
      {order.months > 1 ? (
        <div className="space-y-2">
          <Label htmlFor="refund-keep">{t('keepMonths')}</Label>
          <Input
            id="refund-keep"
            type="number"
            required
            min={0}
            max={order.months - 1}
            value={keep}
            onChange={(e) => setKeep(e.target.value)}
            aria-describedby="refund-keep-hint"
          />
          <p id="refund-keep-hint" className="text-xs text-muted-foreground">{t('keepMonthsHint', { months: order.months })}</p>
        </div>
      ) : null}
      <Note id="refund-note" value={note} onChange={setNote} />
      <Submit busy={busy || cents === null} label={t(manual ? 'takeBack' : 'markRefunded')} />
    </form>
  );
}

function Note({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const t = useTranslations('BillingOrders');
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('reason')}</Label>
      <Textarea id={id} required rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function Submit({ busy, label }: { busy: boolean; label: string }) {
  return (
    <div className="flex justify-end">
      <Button type="submit" disabled={busy}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {label}
      </Button>
    </div>
  );
}
