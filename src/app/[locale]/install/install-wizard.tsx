'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { useRouter } from '@/i18n/navigation';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type InstallStep = 'configure_database' | 'database_unreachable' | 'ready';

/** 数据库没配好时要设置的变量，与 `scripts/prepare-secrets.mjs` 生成的一致 */
const REQUIRED_ENV = [
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN',
  'NEXTAUTH_URL',
  'NEXTAUTH_SECRET',
  'CREDENTIALS_ENCRYPTION_KEY',
  'INSTALL_SECRET',
];

export function InstallWizard({ step }: { step: InstallStep }) {
  const t = useTranslations('InstallWizard');
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [installSecret, setInstallSecret] = useState('');
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function install(e: FormEvent) {
    e.preventDefault();
    setInstalling(true);
    setError(null);
    try {
      const secret = installSecret.trim();
      const r = await fetch('/api/install/complete', {
        method: 'POST',
        headers: secret ? { 'x-install-secret': secret } : {},
      });
      const data = await r.json();
      if (!r.ok) {
        setError([data.message || data.error || t('requestFailed'), ...(data.errors ?? [])].join('\n'));
        setInstalling(false);
        return;
      }
      // 装好后还没有任何账号，先去创建管理员
      router.replace('/sign-up');
    } catch {
      setError(t('requestFailed'));
      setInstalling(false);
    }
  }

  if (step !== 'ready') {
    const unreachable = step === 'database_unreachable';
    return (
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl">{t('title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert variant={unreachable ? 'destructive' : 'default'}>
            <AlertTitle>{t(unreachable ? 'dbUnreachableTitle' : 'noDbTitle')}</AlertTitle>
            <AlertDescription>{t(unreachable ? 'dbUnreachableBody' : 'noDbBody')}</AlertDescription>
          </Alert>
          {!unreachable && (
            <ul className="space-y-1 rounded-lg border bg-muted/30 p-4 font-mono text-xs">
              {REQUIRED_ENV.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          )}
        </CardContent>
        <CardFooter>
          <Button
            type="button"
            className="w-full"
            disabled={refreshing}
            onClick={() => startRefresh(() => router.refresh())}
          >
            {refreshing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('recheck')}
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle className="text-2xl">{t('title')}</CardTitle>
        <CardDescription>{t('intro')}</CardDescription>
      </CardHeader>
      <form onSubmit={install}>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="install-secret">{t('installSecretLabel')}</Label>
            <Input
              id="install-secret"
              type="password"
              autoComplete="off"
              autoFocus
              aria-describedby="install-secret-hint"
              value={installSecret}
              onChange={(e) => setInstallSecret(e.target.value)}
              disabled={installing}
            />
            <p id="install-secret-hint" className="text-xs text-muted-foreground">
              {t('installSecretHint')}
            </p>
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertDescription className="whitespace-pre-wrap">{error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter>
          <Button type="submit" className="w-full" disabled={installing}>
            {installing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('install')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
