import { requireInstalled } from '@/lib/install/install-phase';
import { setRequestLocale } from 'next-intl/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth } from '@/lib/auth';
import { SignInForm } from '@/components/auth/sign-in-up-form';
import { AuthShell } from '@/components/layout/auth-shell';

export default async function SignInPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireInstalled();

  const session = await auth();
  if (session?.user) {
    await localizedRedirect('/dashboard');
  }

  return (
    <AuthShell>
      <SignInForm />
    </AuthShell>
  );
}
