'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { signOut } from 'next-auth/react';

export default function LogoutPage() {
  const t = useTranslations('LogoutPage');
  const params = useParams();
  const locale = typeof params?.locale === 'string' ? params.locale : 'zh-CN';

  useEffect(() => {
    document.cookie = 'sbot_sso_skip=1; Path=/; Max-Age=86400; SameSite=Lax';
    signOut({ callbackUrl: `/${locale}/sign-in?signed_out=1` });
  }, [locale]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center text-muted-foreground">
      {t('signingOut')}
    </div>
  );
}
