import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { PRESET_LIBRARY_OWNER_ID } from '@/lib/preset-library';

// 获取所有用户
export async function GET() {
  const { error, session } = await apiRequirePermission('users:read');
  if (error) return error;

  try {
    // 预设资源库是占位账号，不是真实用户
    const users = (await storage.getUsers()).filter((u) => u.id !== PRESET_LIBRARY_OWNER_ID);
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
    const { name, email, roleIds } = body;

    if (!name) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }

    // 检查邮箱是否已存在
    if (email) {
      const existing = await storage.getUserByEmail(email);
      if (existing) {
        return NextResponse.json({ error: 'Email already exists' }, { status: 400 });
      }
    }

    const user = await storage.createUser({
      name,
      email,
      roleIds: roleIds || [],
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
