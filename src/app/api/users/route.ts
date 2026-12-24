import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { checkGrantedRoles } from '@/lib/auth/role-guard';
import { apiMessage } from '@/lib/i18n/api-message';
import { SYSTEM_ROLES } from '@/types/auth';

// 获取所有用户
export async function GET() {
  const { error, session } = await apiRequirePermission('users:read');
  if (error) return error;

  try {
    const users = await storage.getUsers();
    const roles = await storage.getRoles();
    const oauthByUser = await storage.listOAuthProvidersByUserIds(users.map((u) => u.id));

    const safeUsers = users.map((user) => {
      const providers = oauthByUser.get(user.id) ?? new Set<string>();
      return {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        image: user.image,
        roleIds: user.roleIds,
        roles: user.roleIds.map((rid) => roles.find((r) => r.id === rid)?.name).filter(Boolean),
        isActive: user.isActive,
        hasGithub: providers.has('github'),
        hasGoogle: providers.has('google'),
        hasGitlab: providers.has('gitlab'),
        hasProfilehub: providers.has('profilehub'),
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
      };
    });

    return NextResponse.json({ users: safeUsers });
  } catch (error) {
    console.error('Failed to fetch users:', error);
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}

// 创建用户
export async function POST(request: NextRequest) {
  const { error, session } = await apiRequirePermission('users:create');
  if (error) return error;

  try {
    const body = await request.json();
    const { name, email } = body;
    const roleIds = body.roleIds?.length ? body.roleIds : [SYSTEM_ROLES.MEMBER.id];

    if (!name) {
      return NextResponse.json({ error: await apiMessage('nameRequired') }, { status: 400 });
    }

    const denied = await checkGrantedRoles(session!.user.permissions, roleIds);
    if (denied) {
      return NextResponse.json({ error: await apiMessage(`roleGuard.${denied}`) }, { status: 403 });
    }

    // 检查邮箱是否已存在
    if (email) {
      const existing = await storage.getUserByEmail(email);
      if (existing) {
        return NextResponse.json({ error: await apiMessage('emailTaken') }, { status: 400 });
      }
    }

    const user = await storage.createUser({
      name,
      email: email || undefined,
      roleIds: [...new Set<string>(roleIds)],
      isActive: true,
    });

    return NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        roleIds: user.roleIds,
        isActive: user.isActive,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    console.error('Failed to create user:', error);
    return NextResponse.json({ error: 'Failed to create user' }, { status: 500 });
  }
}
