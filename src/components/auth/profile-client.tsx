'use client';

import { useLocale, useTranslations } from 'next-intl';
import { signIn, signOut } from 'next-auth/react';
import { useRouter } from '@/i18n/navigation';
import { useState } from 'react';
import { sendJson } from '@/lib/http/send-json';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LogOut, Loader2 } from 'lucide-react';

interface ProfileClientProps {
  user: {
    id: string;
    name: string;
    username?: string;
    email?: string;
    image?: string;
    /** 管理员才有 */
    badge?: string;
    linked: boolean;
    /** 有密码的应急管理员可以解除关联，其他人解除后就登录不了 */
    canUnlink: boolean;
  };
  profilehubEnabled: boolean;
}

export function ProfileClient({ user, profilehubEnabled }: ProfileClientProps) {
  const locale = useLocale();
  const router = useRouter();
  const tProfile = useTranslations('Dashboard.profile');
  const tCommon = useTranslations('Common');
  const ui = useTranslations('Ui');
  const [busy, setBusy] = useState(false);

  const bind = async () => {
    setBusy(true);
    if (await sendJson('/api/auth/prepare-profilehub-link', 'POST', undefined, tProfile('bindFailed'))) {
      await signIn('profilehub', { callbackUrl: `/${locale}/profile` });
    }
    setBusy(false);
  };

  const unlink = async () => {
    setBusy(true);
    if (await sendJson('/api/auth/oauth/profilehub', 'DELETE', undefined, tProfile('unlinkFailed'))) router.refresh();
    setBusy(false);
  };

  return (
    <>
      <Card className="flex flex-row items-center gap-4 p-5">
        {user.image ? (
          <img src={user.image} alt="" className="size-14 rounded-full max-sm:size-11" />
        ) : (
          <span className="flex size-14 shrink-0 items-center max-sm:size-11 justify-center rounded-full bg-primary-soft text-xl font-semibold text-brand" aria-hidden>
            {Array.from(user.name)[0]?.toUpperCase()}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
            <span className="min-w-0 truncate">{user.name}</span>
            {user.badge ? <Badge variant="outline">{user.badge}</Badge> : null}
          </h2>
          <p className="truncate text-sm text-muted-foreground">
            {[user.username && user.username !== user.name ? user.username : '', user.email || ui('noEmail')].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Button variant="outline" onClick={() => void signOut({ callbackUrl: `/${locale}/sign-in` })}>
          <LogOut aria-hidden />
          {tCommon('signOut')}
        </Button>
      </Card>

      {user.linked || profilehubEnabled ? (
        <Card className="flex flex-row flex-wrap items-center gap-x-3 gap-y-2 p-5">
          <div className="min-w-0 flex-1">
            <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
              ProfileHub
              {user.linked ? <Badge variant="success">{tProfile('linked')}</Badge> : null}
            </h2>
            <p className="text-sm text-muted-foreground">{tProfile(user.linked ? 'linkedHint' : 'unlinkedHint')}</p>
          </div>
          {!user.linked || user.canUnlink ? (
            <Button type="button" variant={user.linked ? 'ghost' : 'outline'} disabled={busy} onClick={() => void (user.linked ? unlink() : bind())}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {tProfile(user.linked ? 'unlink' : 'bind')}
            </Button>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}
