import { cookies } from 'next/headers';
import { requireInstalled } from '@/lib/install/install-phase';
import { setRequestLocale } from 'next-intl/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth, getAuthSettings } from '@/lib/auth';
import { profilehubReady } from '@/lib/auth/auth-settings';
import { SignInForm } from '@/components/auth/sign-in-up-form';
import { AuthShell } from '@/components/layout/auth-shell';

export default async function SignInPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    error?: string | string[];
    signed_out?: string | string[];
    changed?: string | string[];
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireInstalled();

  const [session, authSettings, sp, cookieStore] = await Promise.all([
    auth(),
    getAuthSettings(),
    searchParams,
    cookies(),
  ]);
  if (session?.user) {
    await localizedRedirect('/dashboard');
  }

  const autoSso =
    profilehubReady(authSettings.providers.profilehub) &&
    !sp.error &&
    sp.signed_out !== '1' &&
    !sp.changed &&
    cookieStore.get('oneid_sso')?.value === '1' &&
    !cookieStore.get('sbot_sso_skip')?.value;

  return (
    <AuthShell>
      <SignInForm autoSso={autoSso} signedOut={sp.signed_out === '1'} />
    </AuthShell>
  );
}
