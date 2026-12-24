'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { USER_LIMIT_KEYS, type UserLimitKey } from '@/lib/security/user-limit-keys';

interface View {
  settings: {
    enabled: boolean;
    baseUrl: string;
    product: string;
    limits: Record<UserLimitKey, number>;
    freeMonthlyCreditUsdMicros?: number;
    paidMonthlyCreditUsdMicros?: number;
    freeAllowManagedModels?: boolean;
    paidAllowManagedModels?: boolean;
    hasToken: boolean;
    hasSigningSecret: boolean;
  };
  sync: { at: number; ok: boolean; skipped: number } | null;
  profilehubReady: boolean;
}

const ERRORS = ['invalid', 'invalidUrl', 'incomplete', 'disabled', 'syncFailed'];

export function BillingSettingsClient() {
  const t = useTranslations('BillingSettingsPage');
  const tp = useTranslations('PlatformSettingsPage');
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState({
    enabled: false,
    baseUrl: '',
    product: '',
    token: '',
    signingSecret: '',
    freeCreditUsd: '0',
    paidCreditUsd: '10',
    freeAllowManagedModels: false,
    paidAllowManagedModels: true,
  });
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const show = useCallback((next: View) => {
    const {
      enabled,
      baseUrl,
      product,
      freeMonthlyCreditUsdMicros = 0,
      paidMonthlyCreditUsdMicros = 10_000_000,
      freeAllowManagedModels = false,
      paidAllowManagedModels = true,
    } = next.settings;
    setView(next);
    setForm({
      enabled,
      baseUrl,
      product,
      token: '',
      signingSecret: '',
      freeCreditUsd: String(freeMonthlyCreditUsdMicros / 1_000_000),
      paidCreditUsd: String(paidMonthlyCreditUsdMicros / 1_000_000),
      freeAllowManagedModels,
      paidAllowManagedModels,
    });
    setLimits(Object.fromEntries(USER_LIMIT_KEYS.map((k) => [k, String(next.settings.limits[k])])));
  }, []);

  /** 成功时返回响应内容，失败时显示原因并返回 null */
  const call = useCallback(
    async (init?: RequestInit): Promise<(View & { count?: number }) | null> => {
      setBusy(true);
      setMsg(null);
      try {
        const res = await fetch('/api/admin/accesshub', init);
        const body = await res.json();
        if (res.ok) return body;
        setMsg(ERRORS.includes(body.error) ? t(`errors.${body.error}`) : t('errors.failed'));
      } catch {
        setMsg(t('errors.failed'));
      } finally {
        setBusy(false);
      }
      return null;
    },
    [t]
  );

  useEffect(() => {
    void call().then((v) => v && show(v));
  }, [call, show]);

  const save = async () => {
    const numbers = Object.fromEntries(
      // 空着不等于 0，0 表示不限
      USER_LIMIT_KEYS.map((k) => [k, limits[k].trim() === '' ? null : Number(limits[k])])
    );
    const freeCreditMicros = Math.max(0, Math.round(Number(form.freeCreditUsd || 0) * 1_000_000));
    const paidCreditMicros = Math.max(0, Math.round(Number(form.paidCreditUsd || 0) * 1_000_000));
    const next = await call({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: form.enabled,
        baseUrl: form.baseUrl,
        product: form.product,
        token: form.token,
        signingSecret: form.signingSecret,
        freeMonthlyCreditUsdMicros: Number.isFinite(freeCreditMicros) ? freeCreditMicros : 0,
        paidMonthlyCreditUsdMicros: Number.isFinite(paidCreditMicros) ? paidCreditMicros : 10_000_000,
        freeAllowManagedModels: form.freeAllowManagedModels,
        paidAllowManagedModels: form.paidAllowManagedModels,
        limits: numbers,
      }),
    });
    if (next) {
      show(next);
      setMsg(t('saved'));
    }
  };

  const sync = async () => {
    const next = await call({ method: 'POST' });
    if (next) {
      setView(next);
      setMsg(t('synced', { count: next.count ?? 0 }));
    }
  };

  if (!view) {
    return msg ? (
      <p role="alert" className="text-sm text-destructive">{msg}</p>
    ) : (
      <div className="flex justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const field = (
    key: 'baseUrl' | 'product' | 'token' | 'signingSecret',
    props: React.ComponentProps<typeof Input> = {}
  ) => (
    <div className="space-y-2">
      <Label htmlFor={key}>{t(key)}</Label>
      <Input
        id={key}
        autoComplete="off"
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        {...props}
      />
      <p className="text-xs text-muted-foreground">{t(`${key}Hint`)}</p>
    </div>
  );
  const savedPlaceholder = (saved: boolean) => (saved ? t('keepSecret') : undefined);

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
          <CardTitle>{t('connectionTitle')}</CardTitle>
          <CardDescription>{t('connectionDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label htmlFor="enabled">{t('enabled')}</Label>
            <Switch
              id="enabled"
              checked={form.enabled}
              onCheckedChange={(enabled) => setForm((f) => ({ ...f, enabled }))}
            />
          </div>
          {field('baseUrl', { placeholder: 'https://accesshub.example.com' })}
          {field('product')}
          {field('token', {
            type: 'password',
            autoComplete: 'new-password',
            placeholder: savedPlaceholder(view.settings.hasToken),
          })}
          {field('signingSecret', {
            type: 'password',
            autoComplete: 'new-password',
            placeholder: savedPlaceholder(view.settings.hasSigningSecret),
          })}
          {view.settings.enabled && (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" onClick={() => void sync()} disabled={busy}>
                {t('sync')}
              </Button>
              <span className="text-sm text-muted-foreground">
                {view.sync
                  ? t(view.sync.ok ? 'lastSync' : 'lastSyncFailed', {
                      datetime: new Date(view.sync.at).toLocaleString(),
                    })
                  : t('neverSynced')}
              </span>
              {view.sync && view.sync.skipped > 0 && (
                <p className="w-full text-sm text-destructive">
                  {t('skipped', { count: view.sync.skipped })}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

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
                value={limits[key]}
                onChange={(e) => setLimits((l) => ({ ...l, [key]: e.target.value }))}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>内置 Claude 模型月度额度分配</CardTitle>
          <CardDescription>
            设置免费版与订阅付费版用户每月可消耗的平台内置 Claude 额度（从平台 Ultra $200/月总池扣减）。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3 rounded-md border p-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="free-managed">免费版允许调用内置模型</Label>
              <Switch
                id="free-managed"
                checked={form.freeAllowManagedModels}
                onCheckedChange={(v) => setForm((f) => ({ ...f, freeAllowManagedModels: v }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="free-credit">免费版月度额度（USD）</Label>
              <Input
                id="free-credit"
                type="number"
                min={0}
                step="0.5"
                value={form.freeCreditUsd}
                onChange={(e) => setForm((f) => ({ ...f, freeCreditUsd: e.target.value }))}
              />
            </div>
          </div>
          <div className="space-y-3 rounded-md border p-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="paid-managed">付费版允许调用内置模型</Label>
              <Switch
                id="paid-managed"
                checked={form.paidAllowManagedModels}
                onCheckedChange={(v) => setForm((f) => ({ ...f, paidAllowManagedModels: v }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="paid-credit">付费版月度额度（USD）</Label>
              <Input
                id="paid-credit"
                type="number"
                min={0}
                step="1"
                value={form.paidCreditUsd}
                onChange={(e) => setForm((f) => ({ ...f, paidCreditUsd: e.target.value }))}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t('save')}
        </Button>
        {msg && <p role="status" className="text-sm text-muted-foreground">{msg}</p>}
      </div>
    </div>
  );
}
