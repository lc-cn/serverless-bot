import { SYSTEM_ROLES } from '@/types/auth';
import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';
import { PlanCard } from '@/components/billing/plan-card';
import { ChangePassword, DeveloperMode } from '@/components/auth/account-extras';
import { DeleteAccount } from '@/components/auth/delete-account';
import { PageHeader } from '@/components/ui/page';
import { ProfileClient } from '@/components/auth/profile-client';
import { listCredentialsForUser } from '@/lib/webauthn/repo';

export default async function ProfilePage() {
  const t = await getTranslations('Dashboard.profile');
  const session = await requireAuth();
  const userId = session.user.id;

  // 获取完整用户信息
  const user = await storage.getUser(userId);
  if (!user) {
    return <div>{t('userNotFound')}</div>;
  }

  const roles = await storage.getRoles();

  const oauth = await storage.listOAuthAccountsForUser(userId);
  const linked = oauth.map((a) => a.provider);
  const hasPassword = Boolean(await storage.getPasswordHash(userId));
  const creds = await listCredentialsForUser(userId);

  const userData = {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    image: user.image,
    roleIds: user.roleIds,
    // 普通用户不需要知道自己是什么角色
    roles: user.roleIds
      .filter((rid) => rid !== SYSTEM_ROLES.MEMBER.id)
      .map((rid) => roles.find((r) => r.id === rid)?.name)
      .filter((name): name is string => !!name),
    linked,
  };

  const passkeys = creds.map((c) => ({
    id: c.id,
    deviceName: c.deviceName ?? null,
    createdAt: c.createdAt ?? null,
  }));

  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <PageHeader title={t('title')} description={t('description')} />

      <div className="grid gap-6 xl:grid-cols-2">
      <ProfileClient user={userData} passkeys={passkeys} />
      {/* 购买页地址来自 AccessHub，不等它返回就先显示其他内容 */}
      <Suspense>
        <PlanCard userId={userId} linked={linked.includes('profilehub')} />
      </Suspense>
      {hasPassword ? <ChangePassword /> : null}
      <DeveloperMode />
      <DeleteAccount name={user.name} hasPassword={hasPassword} />
      </div>
    </div>
  );
}
