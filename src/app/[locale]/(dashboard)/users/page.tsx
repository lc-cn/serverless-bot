import { getTranslations } from 'next-intl/server';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { requirePermission } from '@/lib/auth/permissions';
import { listUsersForAdmin } from '@/lib/auth/user-list';
import { UserListClient } from '@/components/users/user-list-client';

export default async function UsersPage() {
  const session = await requirePermission('users:read');
  const [t, users, settings] = await Promise.all([getTranslations('Dashboard.users'), listUsersForAdmin(), getAuthSettings()]);
  return (
    <UserListClient
      title={t('title')}
      description={t('description')}
      initialUsers={users}
      me={session.user.id}
      profilehubUrl={settings.providers.profilehub.baseUrl}
    />
  );
}
