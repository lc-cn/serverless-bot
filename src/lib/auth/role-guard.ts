import { getUserPermissions, storage } from '@/lib/persistence';

/** 拥有 `x:manage` 就等于拥有该资源的其他权限 */
function covers(owned: Set<string>, permission: string): boolean {
  return owned.has(permission) || owned.has(`${permission.split(':')[0]}:manage`);
}

/** 操作者是否拥有这些权限；不能授予或处置自己没有的权限 */
export function coversAll(owned: string[], permissions: string[]): boolean {
  const set = new Set(owned);
  return permissions.every((p) => covers(set, p));
}

export type RoleGuardError = 'rolesInvalid' | 'rolesTooHigh' | 'userTooHigh' | 'ownRoles' | 'lastSuperAdmin';

/** 检查要授予的角色：必须存在，且不超出操作者自己的权限 */
export async function checkGrantedRoles(
  actorPermissions: string[],
  roleIds: unknown,
): Promise<RoleGuardError | null> {
  if (!Array.isArray(roleIds) || roleIds.some((id) => typeof id !== 'string')) return 'rolesInvalid';
  const roles = await Promise.all(roleIds.map((id) => storage.getRole(id)));
  if (roles.some((r) => !r)) return 'rolesInvalid';
  return coversAll(actorPermissions, roles.flatMap((r) => r!.permissions)) ? null : 'rolesTooHigh';
}

/** 检查能否修改或删除一个用户 */
export async function checkUserChange(
  actor: { id: string; permissions?: string[] },
  target: { id: string; roleIds: string[]; isActive: boolean },
  change: { roleIds?: unknown; isActive?: boolean; remove?: boolean },
): Promise<RoleGuardError | null> {
  const owned = actor.permissions ?? [];
  if (!coversAll(owned, await getUserPermissions(target.id))) return 'userTooHigh';

  const rolesChanged =
    Array.isArray(change.roleIds) &&
    [...new Set(change.roleIds)].sort().join() !== [...target.roleIds].sort().join();
  if (change.roleIds !== undefined) {
    const bad = await checkGrantedRoles(owned, change.roleIds);
    if (bad) return bad;
  }
  const losesAccess = change.isActive === false || change.remove === true;
  if (actor.id === target.id && (rolesChanged || losesAccess)) return 'ownRoles';

  const losesAdmin =
    losesAccess || (rolesChanged && !(change.roleIds as string[]).includes('super_admin'));
  if (target.isActive && target.roleIds.includes('super_admin') && losesAdmin) {
    const others = (await storage.getUsers()).filter(
      (u) => u.id !== target.id && u.isActive && u.roleIds.includes('super_admin'),
    );
    if (others.length === 0) return 'lastSuperAdmin';
  }
  return null;
}
