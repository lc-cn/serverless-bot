'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link, useRouter } from '@/i18n/navigation';
import { formatCents } from '@/lib/billing/format-cents';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';

interface Option {
  code: string;
  months: number;
  priceCents: number;
  currency: string;
}

/** 选时长并下单。没登录或没关联 OneID 的先去处理，再回来买 */
export function BuyOptions({ options, buyer }: { options: Option[]; buyer: 'ready' | 'signedOut' | 'notLinked' }) {
  const t = useTranslations('Pricing');
  const locale = useLocale();
  const router = useRouter();
  const [code, setCode] = useState(options[0].code);
  const [busy, setBusy] = useState(false);

  const buy = async () => {
    setBusy(true);
    const order = await sendJson<{ id: string }>('/api/billing/orders', 'POST', { sku: code }, t('orderFailed'));
    if (order) router.push(`/billing/orders/${order.id}`);
    else setBusy(false);
  };

  return (
    <div className="w-full space-y-4">
      <div role="radiogroup" aria-label={t('duration')} className="space-y-2">
        {options.map((o) => (
          <label
            key={o.code}
            className={cn(
              'flex cursor-pointer items-center gap-3 rounded-md border px-4 py-3 has-focus-visible:ring-2 has-focus-visible:ring-ring',
              o.code === code && 'border-primary bg-primary/5',
            )}
          >
            <input type="radio" name="sku" className="accent-primary" checked={o.code === code} onChange={() => setCode(o.code)} />
            <span className="flex-1 text-sm">{t('months', { count: o.months })}</span>
            <span className="font-semibold tabular-nums">{formatCents(o.priceCents, locale, o.currency)}</span>
          </label>
        ))}
      </div>
      {buyer === 'ready' ? (
        <Button
          className="w-full"
          disabled={busy}
          onClick={() => void buy()}
          data-onetrack-event="cta_click"
          data-onetrack-props={JSON.stringify({ cta_id: 'pricing_buy', section: 'pricing', target: code })}
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('buy')}
        </Button>
      ) : (
        <Button className="w-full" asChild>
          <Link href={buyer === 'signedOut' ? '/sign-in?callbackUrl=/pricing' : '/profile'}>{t(buyer === 'signedOut' ? 'signInToBuy' : 'linkToBuy')}</Link>
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        {t.rich('buyHint', {
          terms: (text) => (
            <Link href="/terms" className="underline underline-offset-2 hover:text-foreground">
              {text}
            </Link>
          ),
          refunds: (text) => (
            <Link href="/refunds" className="underline underline-offset-2 hover:text-foreground">
              {text}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
