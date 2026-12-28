import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { isAdmin, isEmergencyAdmin } from '@/lib/auth/admin';
import { getAuthSettings, profilehubReady } from '@/lib/auth/auth-settings';
import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';
import { PlanCard } from '@/components/billing/plan-card';
import { ChangePassword, DeveloperMode } from '@/components/auth/account-extras';
import { DeleteAccount } from '@/components/auth/delete-account';
import { PageHeader } from '@/components/ui/page';
import { ProfileClient } from '@/components/auth/profile-client';

export default async function ProfilePage() {
  const t = await getTranslations('Dashboard.profile');
  const session = await requireAuth();
  const userId = session.user.id;

  // 获取完整用户信息
  const user = await storage.getUser(userId);
  if (!user) {
    return <div>{t('userNotFound')}</div>;
  }

  const linked = (await storage.listOAuthAccountsForUser(userId)).some((a) => a.provider === 'profilehub');
  const [emergency, admin, settings] = await Promise.all([isEmergencyAdmin(userId), isAdmin(userId), getAuthSettings()]);

  const userData = {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    image: user.image,
    // 普通用户不需要知道自己是什么角色
    badge: emergency ? t('emergencyAdmin') : admin ? t('admin') : undefined,
    linked,
    canUnlink: emergency,
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <PageHeader title={t('title')} description={t('description')} />

      <div className="grid gap-6 xl:grid-cols-2">
      <ProfileClient user={userData} profilehubEnabled={profilehubReady(settings.providers.profilehub)} />
      {/* 购买页地址来自 AccessHub，不等它返回就先显示其他内容 */}
      <Suspense>
        <PlanCard userId={userId} linked={linked} />
      </Suspense>
      {emergency ? <ChangePassword /> : null}
      <DeveloperMode />
      <DeleteAccount name={user.name} hasPassword={Boolean(await storage.getPasswordHash(userId))} />
      </div>
    </div>
  );
}
