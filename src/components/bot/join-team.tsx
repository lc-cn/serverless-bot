'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Link, useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';
import { PlatformMark } from './platform-mark';

export function JoinTeam({ token, bot, me }: { token: string; bot: { name: string; platform: string }; /** 还没登录时是 null */ me: string | null }) {
  const t = useTranslations('Team');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    const done = await sendJson<{ url: string }>('/api/join', 'POST', { token }, t('joinFailed'));
    if (done) router.replace(done.url);
    else setBusy(false);
  };
  return (
    <Card className="items-center gap-5 p-6 text-center">
      <PlatformMark platform={bot.platform} className="size-14" />
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">{t('joinTitle', { name: bot.name })}</h1>
        <p className="text-sm text-muted-foreground">{t('joinHint')}</p>
      </div>
      {me === null ? (
        <Button asChild className="w-full">
          <Link href={`/sign-in?${new URLSearchParams({ callbackUrl: `/join/${token}` })}`}>{t('joinSignIn')}</Link>
        </Button>
      ) : (
        <>
          <Button type="button" className="w-full" disabled={busy} onClick={() => void join()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('join')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('joinAs', { name: me })}</p>
        </>
      )}
    </Card>
  );
}
