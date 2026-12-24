'use client';

import { useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { signOut } from 'next-auth/react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { sendJson } from '@/lib/http/send-json';

export function DeleteAccount({ name, hasPassword }: { name: string; hasPassword: boolean }) {
  const t = useTranslations('DeleteAccount');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    setOpen(false);
    setConfirm('');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await sendJson('/api/account', 'DELETE', { confirm }, t('failed'))) {
      await signOut({ callbackUrl: `/${locale}` });
      return;
    }
    setBusy(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button type="button" variant="outline" className="text-destructive" onClick={() => setOpen(true)}>
          {t('open')}
        </Button>
      </CardContent>
      <Overlay isOpen={open} onClose={close} title={t('title')}>
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm">{t('warning')}</p>
          <div className="space-y-2">
            <Label htmlFor="delete-confirm">{hasPassword ? t('password') : t('typeName', { name })}</Label>
            <Input
              id="delete-confirm"
              type={hasPassword ? 'password' : 'text'}
              autoComplete={hasPassword ? 'current-password' : 'off'}
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || !confirm}>
              {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
              {t('submit')}
            </Button>
          </div>
        </form>
      </Overlay>
    </Card>
  );
}
