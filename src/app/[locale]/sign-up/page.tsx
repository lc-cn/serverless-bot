import { requireInstalled } from '@/lib/install/install-phase';
import { setRequestLocale } from 'next-intl/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth, getAuthSettings } from '@/lib/auth';
import { storage } from '@/lib/persistence';
import { SignUpForm } from '@/components/auth/sign-in-up-form';
import { AuthShell } from '@/components/layout/auth-shell';

export default async function SignUpPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireInstalled();

  const [session, settings] = await Promise.all([auth(), getAuthSettings()]);
  if (session?.user) {
    await localizedRedirect('/dashboard');
  }
  if (!settings.registrationEnabled && (await storage.hasActiveSuperAdmin())) {
    await localizedRedirect('/sign-in');
  }

  return (
    <AuthShell>
      <SignUpForm />
    </AuthShell>
  );
}
