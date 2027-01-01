'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert } from '@/components/ui/page';
import type { ManagerStatus } from '@/lib/bots/telegram-manager';
import { errorText } from '@/lib/http/api-wire-error';

const PATH = '/api/admin/telegram-manager';

/** 平台自己的 Telegram 管理机器人，设好以后用户能一键创建机器人 */
export function TelegramManagerCard() {
  const t = useTranslations('PlatformSettingsPage.telegramManager');
  /** undefined 是还没读到 */
  const [manager, setManager] = useState<ManagerStatus | undefined>();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');

  const call = async (method: 'GET' | 'PUT' | 'DELETE', body?: object) => {
    setBusy(true);
    setError('');
    const res = await fetch(PATH, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(errorText(data, t('failed')));
    setManager(data.manager);
    setToken('');
    setRemoving(false);
  };

  useEffect(() => {
    void call('GET');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = (e: FormEvent) => {
    e.preventDefault();
    void call('PUT', { token: token.trim() });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {manager ? <p role="status" className="text-sm">{t(`state.${manager.state}`, { bot: manager.username })}</p> : null}
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="telegram-manager">{t(manager ? 'replace' : 'token')}</Label>
            <Input id="telegram-manager" type="password" autoComplete="new-password" required value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          {error ? <ErrorAlert error={error} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !token.trim()}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('save')}
            </Button>
            {manager ? (
              <Button type="button" variant="outline" disabled={busy} onClick={() => (removing ? void call('DELETE') : setRemoving(true))}>
                {t(removing ? 'removeSure' : 'remove')}
              </Button>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
