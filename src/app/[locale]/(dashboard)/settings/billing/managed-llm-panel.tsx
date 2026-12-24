'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { formatUsd } from '@/lib/billing/format-usd';

const PROTOCOLS = ['anthropic', 'openai_compatible', 'gemini'] as const;
const PRICES = [
  'inputPricePerMtokMicros',
  'outputPricePerMtokMicros',
  'cacheReadPricePerMtokMicros',
  'cacheWritePricePerMtokMicros',
] as const;
const ERRORS = ['invalid', 'invalidExtraJson', 'invalidUrl', 'duplicateModel', 'incomplete', 'noModel'];

type PriceKey = (typeof PRICES)[number];
type Model = {
  id: string;
  displayName: string;
  description: string;
  upstreamModel: string;
  requiresPaidPlan: boolean;
  enabled: boolean;
  isDefault: boolean;
} & Record<PriceKey, number>;

interface View {
  settings: {
    enabled: boolean;
    providerId: string;
    providerName: string;
    protocol: (typeof PROTOCOLS)[number];
    apiBaseUrl: string;
    extraJson: string;
    monthlyBudgetUsdMicros: number;
    maxOutputTokens: number;
    budgetAlertPercent: number;
    exhaustedAction: 'block' | 'fallback';
    fallbackModelId: string;
    models: Model[];
    hasApiKey: boolean;
  };
  poolStats: {
    billingMonth: string;
    spentUsdMicros: number;
    requestCount: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    utilizationPercent: number;
  };
}

/** 编辑中的模型：价格按美元填写，保存时换算 */
type ModelForm = Omit<Model, PriceKey> & Record<PriceKey, string> & { key: number };

let nextKey = 0;
const toForm = (m: Model): ModelForm => ({
  ...m,
  ...(Object.fromEntries(PRICES.map((k) => [k, String(m[k] / 1_000_000)])) as Record<PriceKey, string>),
  key: nextKey++,
});
const micros = (usd: string) => (usd.trim() === '' ? null : Math.round(Number(usd) * 1_000_000));

export function ManagedLlmPanel() {
  const t = useTranslations('ManagedLlm');
  const locale = useLocale();
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState<{
    enabled: boolean;
    protocol: View['settings']['protocol'];
    apiBaseUrl: string;
    apiKey: string;
    extraJson: string;
    budgetUsd: string;
    maxOutputTokens: string;
    alertPercent: string;
    exhaustedAction: 'block' | 'fallback';
    fallbackModelId: string;
  } | null>(null);
  const [models, setModels] = useState<ModelForm[]>([]);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);

  const show = useCallback((next: View) => {
    const s = next.settings;
    setView(next);
    setForm({
      enabled: s.enabled,
      protocol: s.protocol,
      apiBaseUrl: s.apiBaseUrl,
      apiKey: '',
      extraJson: s.extraJson,
      budgetUsd: String(s.monthlyBudgetUsdMicros / 1_000_000),
      maxOutputTokens: String(s.maxOutputTokens),
      alertPercent: String(s.budgetAlertPercent),
      exhaustedAction: s.exhaustedAction,
      fallbackModelId: s.fallbackModelId,
    });
    setModels(s.models.map(toForm));
  }, []);

  /** 成功时返回响应内容，失败时显示原因并返回 null */
  const call = useCallback(
    async (method: 'GET' | 'PUT' | 'POST', payload?: unknown) => {
      setMsg(null);
      try {
        const res = await fetch('/api/admin/managed-llm', {
          method,
          ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
        });
        const body = await res.json();
        if (res.ok) return body;
        setMsg({
          text: ERRORS.includes(body.error)
            ? t(`errors.${body.error}`)
            : method === 'POST' && body.error
              ? t('errors.testFailed', { reason: body.error })
              : t('errors.failed'),
          bad: true,
        });
      } catch {
        setMsg({ text: t('errors.failed'), bad: true });
      }
      return null;
    },
    [t],
  );

  useEffect(() => {
    void call('GET').then((v) => v && show(v));
  }, [call, show]);

  if (!view || !form) {
    return msg ? (
      <p role="alert" className="text-sm text-destructive">{msg.text}</p>
    ) : (
      <div className="flex justify-center py-12">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save');
    const { budgetUsd, alertPercent, maxOutputTokens, ...rest } = form;
    const next = await call('PUT', {
      ...rest,
      providerId: view.settings.providerId,
      providerName: view.settings.providerName,
      monthlyBudgetUsdMicros: micros(budgetUsd),
      maxOutputTokens: Number(maxOutputTokens),
      budgetAlertPercent: Number(alertPercent),
      models: models.map(({ key: _, ...m }) => ({
        ...m,
        ...Object.fromEntries(PRICES.map((k) => [k, micros(m[k])])),
      })),
    });
    if (next) {
      show(next);
      setMsg({ text: t('saved'), bad: false });
    }
    setBusy(null);
  };

  const test = async () => {
    setBusy('test');
    const result = await call('POST', {});
    if (result) setMsg({ text: t('testOk', { model: result.model, ms: result.latencyMs }), bad: false });
    setBusy(null);
  };

  const set = (patch: Partial<typeof form>) => setForm((f) => f && { ...f, ...patch });
  const setModel = (key: number, patch: Partial<ModelForm>) =>
    setModels((all) => all.map((m) => (m.key === key ? { ...m, ...patch } : m)));

  const { poolStats: stats, settings } = view;
  const budget = settings.monthlyBudgetUsdMicros;
  const exhausted = budget > 0 && stats.spentUsdMicros >= budget;
  const near = budget > 0 && stats.utilizationPercent >= settings.budgetAlertPercent;
  const totals = [
    [t('requests'), stats.requestCount],
    [t('inputTokens'), stats.totalInputTokens],
    [t('outputTokens'), stats.totalOutputTokens],
  ] as const;

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('usageTitle', { month: stats.billingMonth })}
            {(exhausted || near) && <Badge variant="destructive">{t(exhausted ? 'exhausted' : 'near')}</Badge>}
          </CardTitle>
          <CardDescription>{t('usageDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t('spent')}</span>
              <span className="font-medium tabular-nums">
                {formatUsd(stats.spentUsdMicros)} / {budget > 0 ? formatUsd(budget) : t('unlimited')}
              </span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
              <div
                className={`h-full ${near ? 'bg-destructive' : 'bg-primary'}`}
                style={{ width: `${stats.utilizationPercent}%` }}
              />
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-2 text-sm sm:gap-4">
            {totals.map(([label, value]) => (
              <div key={label} className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-semibold tabular-nums">{value.toLocaleString(locale)}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('connectionTitle')}</CardTitle>
          <CardDescription>{t('connectionDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label htmlFor="managed-enabled">{t('enabled')}</Label>
            <Switch id="managed-enabled" checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="managed-protocol">{t('protocol')}</Label>
              <Select value={form.protocol} onValueChange={(v) => set({ protocol: v as typeof form.protocol })}>
                <SelectTrigger id="managed-protocol" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROTOCOLS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {t(`protocols.${p}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="managed-base-url">{t('baseUrl')}</Label>
              <Input
                id="managed-base-url"
                type="url"
                placeholder="https://"
                value={form.apiBaseUrl}
                onChange={(e) => set({ apiBaseUrl: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="managed-api-key">{t('apiKey')}</Label>
              <Input
                id="managed-api-key"
                type="password"
                autoComplete="new-password"
                value={form.apiKey}
                onChange={(e) => set({ apiKey: e.target.value })}
                placeholder={settings.hasApiKey ? t('keepKey') : undefined}
              />
              <p className="text-xs text-muted-foreground">{t('apiKeyHint')}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="managed-max-output">{t('maxOutputTokens')}</Label>
              <Input
                id="managed-max-output"
                type="number"
                required
                min={100}
                max={32_000}
                value={form.maxOutputTokens}
                onChange={(e) => set({ maxOutputTokens: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">{t('maxOutputHint')}</p>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="managed-extra-json">{t('extraJson')}</Label>
            <Textarea
              id="managed-extra-json"
              rows={3}
              value={form.extraJson}
              onChange={(e) => set({ extraJson: e.target.value })}
              placeholder='{"http":{"auth":"bearer"}}'
              className="font-mono text-xs"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('budgetTitle')}</CardTitle>
          <CardDescription>{t('budgetDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="budget-usd">{t('budget')}</Label>
            <Input
              id="budget-usd"
              type="number"
              required
              min={0}
              step="any"
              value={form.budgetUsd}
              onChange={(e) => set({ budgetUsd: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">{t('budgetHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="alert-pct">{t('alertPercent')}</Label>
            <Input
              id="alert-pct"
              type="number"
              required
              min={1}
              max={100}
              value={form.alertPercent}
              onChange={(e) => set({ alertPercent: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="exhausted-action">{t('exhaustedAction')}</Label>
            <Select
              value={form.exhaustedAction}
              onValueChange={(v) => set({ exhaustedAction: v as typeof form.exhaustedAction })}
            >
              <SelectTrigger id="exhausted-action" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="block">{t('actionBlock')}</SelectItem>
                <SelectItem value="fallback">{t('actionFallback')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {form.exhaustedAction === 'fallback' && (
            <div className="space-y-2">
              <Label htmlFor="fallback-model">{t('fallbackModel')}</Label>
              <Select value={form.fallbackModelId} onValueChange={(fallbackModelId) => set({ fallbackModelId })}>
                <SelectTrigger id="fallback-model" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {models
                    .filter((m) => m.id.trim())
                    .map((m) => (
                      <SelectItem key={m.key} value={m.id}>
                        {m.displayName || m.id}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{t('modelsTitle')}</CardTitle>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setModels((all) => [
                  ...all,
                  {
                    id: '',
                    displayName: '',
                    description: '',
                    upstreamModel: '',
                    requiresPaidPlan: true,
                    enabled: true,
                    isDefault: false,
                    ...(Object.fromEntries(PRICES.map((k) => [k, ''])) as Record<PriceKey, string>),
                    key: nextKey++,
                  },
                ])
              }
            >
              <Plus className="mr-1 size-4" />
              {t('addModel')}
            </Button>
          </div>
          <CardDescription>{t('modelsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {models.map((m) => (
            <fieldset key={m.key} className="space-y-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Switch
                    aria-label={t('modelEnabled')}
                    checked={m.enabled}
                    onCheckedChange={(enabled) => setModel(m.key, { enabled })}
                  />
                  <span className="font-medium">{m.displayName || t('newModel')}</span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t('removeModel')}
                  onClick={() => setModels((all) => all.filter((x) => x.key !== m.key))}
                >
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {(['displayName', 'upstreamModel', 'id'] as const).map((field) => (
                  <div key={field} className="space-y-1">
                    <Label className="text-xs" htmlFor={`${field}-${m.key}`}>
                      {t(`model.${field}`)}
                    </Label>
                    <Input
                      id={`${field}-${m.key}`}
                      required
                      value={m[field]}
                      onChange={(e) => setModel(m.key, { [field]: e.target.value })}
                    />
                  </div>
                ))}
                <div className="space-y-1 sm:col-span-3">
                  <Label className="text-xs" htmlFor={`description-${m.key}`}>
                    {t('model.description')}
                  </Label>
                  <Input
                    id={`description-${m.key}`}
                    value={m.description}
                    onChange={(e) => setModel(m.key, { description: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {PRICES.map((price) => (
                  <div key={price} className="space-y-1">
                    <Label className="text-xs" htmlFor={`${price}-${m.key}`}>
                      {t(`model.${price}`)}
                    </Label>
                    <Input
                      id={`${price}-${m.key}`}
                      type="number"
                      required
                      min={0}
                      step="any"
                      value={m[price]}
                      onChange={(e) => setModel(m.key, { [price]: e.target.value })}
                    />
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                <div className="flex items-center gap-2">
                  <Switch
                    id={`paid-${m.key}`}
                    checked={m.requiresPaidPlan}
                    onCheckedChange={(requiresPaidPlan) => setModel(m.key, { requiresPaidPlan })}
                  />
                  <Label htmlFor={`paid-${m.key}`}>{t('model.requiresPaidPlan')}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    id={`default-${m.key}`}
                    checked={m.isDefault}
                    onCheckedChange={(isDefault) =>
                      setModels((all) => all.map((x) => ({ ...x, isDefault: isDefault && x.key === m.key })))
                    }
                  />
                  <Label htmlFor={`default-${m.key}`}>{t('model.isDefault')}</Label>
                </div>
              </div>
            </fieldset>
          ))}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy !== null}>
          {busy === 'save' ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={() => void test()} disabled={busy !== null}>
          {busy === 'test' ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {t('test')}
        </Button>
        {msg && (
          <p
            role="status"
            className={`min-w-0 break-words text-sm ${msg.bad ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {msg.text}
          </p>
        )}
      </div>
    </form>
  );
}
