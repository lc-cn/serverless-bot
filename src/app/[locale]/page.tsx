import { cookies } from 'next/headers';
import { requireInstalled } from '@/lib/install/install-phase';
import { setRequestLocale } from 'next-intl/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth, getAuthSettings } from '@/lib/auth';
import { profilehubReady } from '@/lib/auth/auth-settings';
import { HomeLanding } from '@/components/marketing/home-landing';

export default async function Home({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ aff?: string | string[] }>;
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
  if (
    !sp?.aff &&
    profilehubReady(authSettings.providers.profilehub) &&
    cookieStore.get('oneid_sso')?.value === '1' &&
    !cookieStore.get('sbot_sso_skip')?.value
  ) {
    await localizedRedirect('/sign-in');
  }

  const registrationEnabled = authSettings.registrationEnabled;

  return <HomeLanding registrationEnabled={registrationEnabled} />;
}
