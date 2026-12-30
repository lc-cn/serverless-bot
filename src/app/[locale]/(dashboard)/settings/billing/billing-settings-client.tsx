'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Link } from '@/i18n/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Switch } from '@/components/ui/switch';
import type { BillingSettings } from '@/lib/billing/billing-settings';
import { parseYuan } from '@/lib/billing/format-cents';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { AfdianCard, type AfdianView } from './afdian-card';
import { ReportsCard, type ReportsView } from './reports-card';
import { USER_LIMIT_KEYS } from '@/lib/security/user-limit-keys';

type Settings = Omit<BillingSettings, 'channels'> & { channels: { afdian: { userId: string } } };

interface View {
  settings: Settings;
  afdian: AfdianView;
  reports: ReportsView;
  profilehubReady: boolean;
}

interface SkuRow {
  code: string;
  months: number;
  price: string;
  onSale: boolean;
  planId: string;
  unit: string;
}

/** 输入框里的内容，保存时再转成数字 */
interface Form {
  enabled: boolean;
  salesOpen: boolean;
  graceDays: string;
  contact: string;
  reports: Record<'onead' | 'onetrack', boolean>;
  afdian: { userId: string; token: string };
  name: string;
  skus: SkuRow[];
  limits: Record<string, string>;
  ai: Record<'free' | 'paid', { allowed: boolean; tokens: string; usd: string }>;
}

function toForm({ enabled, salesOpen, graceDays, contact, reports, channels, free, tiers: [tier] }: Settings): Form {
  const ai = (a: BillingSettings['free']) => ({
    allowed: a.allowManagedModels,
    tokens: String(a.monthlyTokens),
    usd: String(a.monthlyCreditUsdMicros / 1_000_000),
  });
  return {
    enabled,
    salesOpen,
    graceDays: String(graceDays),
    contact,
    reports: { onead: reports.onead !== null, onetrack: reports.onetrack !== null },
    afdian: { userId: channels.afdian.userId, token: '' },
    name: tier.name,
    skus: tier.skus.map((s) => ({ code: s.code, months: s.months, price: String(s.priceCents / 100), onSale: s.onSale, planId: s.channels.afdian?.planId ?? '', unit: String(s.channels.afdian?.monthsPerUnit ?? 1) })),
    limits: Object.fromEntries(USER_LIMIT_KEYS.map((k) => [k, String(tier.limits[k])])),
    ai: { free: ai(free), paid: ai(tier) },
  };
}

/** 空着不等于 0（0 表示不限），留给服务器提示填写 */
const number = (value: string, scale = 1) => (value.trim() === '' ? null : Math.round(Number(value) * scale));

function toSettings(form: Form, saved: Settings) {
  const ai = (a: Form['ai']['free']) => ({
    allowManagedModels: a.allowed,
    monthlyTokens: number(a.tokens),
    monthlyCreditUsdMicros: number(a.usd, 1_000_000),
  });
  const [tier, ...rest] = saved.tiers;
  return {
    enabled: form.enabled,
    salesOpen: form.salesOpen,
    graceDays: number(form.graceDays),
    contact: form.contact,
    // 具体从什么时候开始由服务器记
    reports: { onead: form.reports.onead ? 0 : null, onetrack: form.reports.onetrack ? 0 : null },
    channels: { afdian: form.afdian },
    free: ai(form.ai.free),
    tiers: [
      {
        ...tier,
        ...ai(form.ai.paid),
        name: form.name,
        limits: Object.fromEntries(USER_LIMIT_KEYS.map((k) => [k, number(form.limits[k])])),
        skus: form.skus.map(({ price, planId, unit, ...s }) => {
          const old = tier.skus.find((x) => x.code === s.code);
          return { currency: 'CNY', ...old, ...s, priceCents: parseYuan(price), channels: planId.trim() ? { afdian: { planId, monthsPerUnit: number(unit) } } : {} };
        }),
      },
      ...rest,
    ],
  };
}

export function BillingSettingsClient() {
  const t = useTranslations('BillingSettingsPage');
  const tp = useTranslations('PlatformSettingsPage');
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [newMonths, setNewMonths] = useState('');

  const show = useCallback((next: View) => {
    setView(next);
    setForm(toForm(next.settings));
  }, []);

  useEffect(() => {
    getJson<View>('/api/admin/billing', t('loadFailed')).then(show, (e) => setError(reason(e, t('loadFailed'))));
  }, [show, t]);

  if (!view || !form) return error ? <ErrorAlert error={error} /> : <LoadingBlock label={t('loading')} lines={6} />;

  const patch = (next: Partial<Form>) => setForm({ ...form, ...next });
  const patchSku = (code: string, next: Partial<SkuRow>) =>
    patch({ skus: form.skus.map((s) => (s.code === code ? { ...s, ...next } : s)) });
  const patchAi = (plan: 'free' | 'paid', next: Partial<Form['ai']['free']>) =>
    patch({ ai: { ...form.ai, [plan]: { ...form.ai[plan], ...next } } });

  const months = Number(newMonths);
  const canAdd = Number.isInteger(months) && months >= 1 && months <= 36 && !form.skus.some((s) => s.months === months);
  const addSku = () => {
    const code = `${view.settings.tiers[0].code}-${months}m`;
    patch({ skus: [...form.skus, { code, months, price: '', onSale: true, planId: '', unit: '1' }].sort((a, b) => a.months - b.months) });
    setNewMonths('');
  };

  const save = async () => {
    setBusy(true);
    const next = await sendJson<View>('/api/admin/billing', 'PUT', toSettings(form, view.settings), t('saveFailed'));
    setBusy(false);
    if (!next) return;
    show(next);
    toast.success(t('saved'));
  };

  return (
    <div className="space-y-6">
      {!view.profilehubReady && (
        <Alert>
          <AlertDescription>
            {t('needProfilehub')}{' '}
            <Link href="/settings/auth" className="text-primary underline-offset-4 hover:underline">
              {t('openAuthSettings')}
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('planTitle')}</CardTitle>
          <CardDescription>{t('planDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="enabled" className="min-w-0">
              <span className="block">{t('enabled')}</span>
              <span className="block text-xs font-normal text-muted-foreground">{t('enabledHint')}</span>
            </Label>
            <Switch id="enabled" checked={form.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
          </div>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="sales-open" className="min-w-0">
              <span className="block">{t('salesOpen')}</span>
              <span className="block text-xs font-normal text-muted-foreground">{t('salesOpenHint')}</span>
            </Label>
            <Switch id="sales-open" checked={form.salesOpen} onCheckedChange={(salesOpen) => patch({ salesOpen })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="tier-name">{t('name')}</Label>
            <Input id="tier-name" value={form.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} className="sm:max-w-xs" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="grace-days">{t('graceDays')}</Label>
            <Input id="grace-days" type="number" min={0} max={60} value={form.graceDays} onChange={(e) => patch({ graceDays: e.target.value })} className="w-28" aria-describedby="grace-days-hint" />
            <p id="grace-days-hint" className="text-xs text-muted-foreground">{t('graceDaysHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="contact">{t('contact')}</Label>
            <Input id="contact" value={form.contact} maxLength={200} onChange={(e) => patch({ contact: e.target.value })} className="sm:max-w-md" aria-describedby="contact-hint" />
            <p id="contact-hint" className="text-xs text-muted-foreground">
              {t.rich('contactHint', {
                link: (text) => (
                  <Link href="/refunds" className="text-primary underline-offset-4 hover:underline">
                    {text}
                  </Link>
                ),
              })}
            </p>
          </div>
          <div className="space-y-3">
            <p className="text-sm font-medium">{t('prices')}</p>
            <ul className="divide-y divide-border rounded-md border">
              {form.skus.map((s) => (
                <li key={s.code} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
                  <span className="w-20 text-sm">{t('months', { count: s.months })}</span>
                  <div className="flex items-center gap-2">
                    <Input
                      className="w-28"
                      inputMode="decimal"
                      value={s.price}
                      onChange={(e) => patchSku(s.code, { price: e.target.value })}
                      aria-label={t('priceOf', { count: s.months })}
                    />
                    <span className="text-sm text-muted-foreground">{t('yuan')}</span>
                  </div>
                  <Input
                    className="min-w-40 flex-1 basis-48"
                    value={s.planId}
                    onChange={(e) => patchSku(s.code, { planId: e.target.value })}
                    placeholder={t('planId')}
                    aria-label={t('planIdOf', { count: s.months })}
                    autoComplete="off"
                  />
                  {s.months > 1 && s.planId ? (
                    <label className="flex items-center gap-2 text-sm text-muted-foreground">
                      {t('unit')}
                      <Input className="w-16" type="number" min={1} max={s.months} value={s.unit} onChange={(e) => patchSku(s.code, { unit: e.target.value })} />
                      {t('unitMonths')}
                    </label>
                  ) : null}
                  <div className="ml-auto flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">{t(s.onSale ? 'onSale' : 'offSale')}</span>
                    <Switch
                      checked={s.onSale}
                      onCheckedChange={(onSale) => patchSku(s.code, { onSale })}
                      aria-label={t('saleOf', { count: s.months })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('removeSku', { count: s.months })}
                      onClick={() => patch({ skus: form.skus.filter((x) => x.code !== s.code) })}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-2">
              <Input
                className="w-28"
                type="number"
                min={1}
                max={36}
                value={newMonths}
                onChange={(e) => setNewMonths(e.target.value)}
                placeholder={t('monthsPlaceholder')}
                aria-label={t('newMonths')}
              />
              <Button type="button" variant="outline" onClick={addSku} disabled={!canAdd}>
                <Plus aria-hidden />
                {t('addSku')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('pricesHint')}</p>
          </div>
        </CardContent>
      </Card>

      <AfdianCard
        key={view.afdian.sync?.at}
        view={view.afdian}
        savedUserId={view.settings.channels.afdian.userId}
        userId={form.afdian.userId}
        token={form.afdian.token}
        onChange={(next) => patch({ afdian: { ...form.afdian, ...next } })}
      />

      <ReportsCard view={view.reports} on={form.reports} onChange={(next) => patch({ reports: { ...form.reports, ...next } })} />

      <Card>
        <CardHeader>
          <CardTitle>{t('limitsTitle')}</CardTitle>
          <CardDescription>
            {t('limitsDesc')}{' '}
            <Link href="/settings/platform" className="text-primary underline-offset-4 hover:underline">
              {t('openPlatformSettings')}
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {USER_LIMIT_KEYS.map((key) => (
            <div key={key} className="space-y-2">
              <Label htmlFor={key}>{tp(key)}</Label>
              <Input
                id={key}
                type="number"
                min={0}
                max={100_000}
                value={form.limits[key]}
                onChange={(e) => patch({ limits: { ...form.limits, [key]: e.target.value } })}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('aiTitle')}</CardTitle>
          <CardDescription>{t('aiDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {(['free', 'paid'] as const).map((plan) => (
            <div key={plan} className="space-y-4 rounded-md border p-4">
              <div className="flex items-center justify-between">
                <Label htmlFor={`${plan}-managed`}>{t(`ai.${plan}`)}</Label>
                <Switch
                  id={`${plan}-managed`}
                  checked={form.ai[plan].allowed}
                  onCheckedChange={(allowed) => patchAi(plan, { allowed })}
                />
              </div>
              {(['tokens', 'usd'] as const).map((field) => (
                <div key={field} className="space-y-1.5">
                  <Label htmlFor={`${plan}-${field}`}>{t(`ai.${field}`)}</Label>
                  <Input
                    id={`${plan}-${field}`}
                    type="number"
                    min={0}
                    step={field === 'tokens' ? 1 : 'any'}
                    value={form.ai[plan][field]}
                    onChange={(e) => patchAi(plan, { [field]: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">{t(`ai.${field}Hint`)}</p>
                </div>
              ))}
            </div>
          ))}
        </CardContent>
      </Card>

      <Button type="button" onClick={() => void save()} disabled={busy}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {t('save')}
      </Button>
    </div>
  );
}
