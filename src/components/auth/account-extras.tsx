'use client';

import { useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { signOut } from 'next-auth/react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useDeveloperMode } from '@/components/layout/use-developer-mode';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/http/send-json';
import { PasswordInput } from './password-input';

export function ChangePassword() {
  const t = useTranslations('Dashboard.profile');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    setOpen(false);
    setCurrent('');
    setNext('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await sendJson('/api/account/password', 'PUT', { current, next }, t('passwordFailed'))) {
      toast.success(t('passwordChanged'));
      await signOut({ callbackUrl: `/${locale}/sign-in` });
      return;
    }
    setBusy(false);
  };

  return (
    <Card className="flex flex-row flex-wrap items-center justify-between gap-3 p-5">
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{t('password')}</h2>
        <p className="text-sm text-muted-foreground">{t('passwordHint')}</p>
      </div>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {t('changePassword')}
      </Button>
      <Overlay isOpen={open} onClose={close} title={t('changePassword')}>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="password-current">{t('passwordCurrent')}</Label>
            <PasswordInput id="password-current" autoComplete="current-password" required maxLength={128} value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password-next">{t('passwordNext')}</Label>
            <PasswordInput id="password-next" autoComplete="new-password" required minLength={8} maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t('passwordRule')}</p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('changePassword')}
            </Button>
          </div>
        </form>
      </Overlay>
    </Card>
  );
}

/** 平时用不到，所以不放在侧栏里 */
export function DeveloperMode() {
  const t = useTranslations('Dashboard.profile');
  const [on, setOn] = useDeveloperMode();
  return (
    <Card className="flex flex-row items-center justify-between gap-4 p-5">
      <Label htmlFor="developer-mode" className="min-w-0">
        <span className="block text-base font-semibold">{t('developer')}</span>
        <span className="block text-sm font-normal text-muted-foreground">{t('developerHint')}</span>
      </Label>
      <Switch id="developer-mode" checked={on} onCheckedChange={setOn} />
    </Card>
  );
}
