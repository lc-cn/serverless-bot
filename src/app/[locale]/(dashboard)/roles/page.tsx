import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/permissions';
import { hasPermission, storage } from '@/lib/persistence';
import { RoleListClient } from '@/components/roles/role-list-client';
import { PERMISSIONS } from '@/types/auth';

export default async function RolesPage() {
  const session = await requirePermission('roles:read');
  const t = await getTranslations('Dashboard.roles');

  // 服务端获取数据
  const roles = await storage.getRoles();
  const availablePermissions = Object.values(PERMISSIONS);

  return (
      <RoleListClient
        title={t('title')}
        description={t('description')}
        initialRoles={roles}
        availablePermissions={availablePermissions}
        canManage={hasPermission(session.user.permissions || [], ['roles:update'])}
      />
  );
}
