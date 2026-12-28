import { requireInstalled } from '@/lib/install/install-phase';
import { setRequestLocale } from 'next-intl/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { auth } from '@/lib/auth';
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

  const session = await auth();
  if (session?.user) {
    await localizedRedirect('/dashboard');
  }
  // 其他人的账号都在 ProfileHub 注册，登录页会带过去
  if (await storage.hasActiveSuperAdmin()) {
    await localizedRedirect('/sign-in');
  }

  return (
    <AuthShell>
      <SignUpForm />
    </AuthShell>
  );
}
