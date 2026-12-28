import { NextResponse } from 'next/server';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { listUsersForAdmin } from '@/lib/auth/user-list';

// 获取所有用户
export async function GET() {
  const { error } = await apiRequirePermission('users:read');
  if (error) return error;

  try {
    return NextResponse.json({ users: await listUsersForAdmin() });
  } catch (error) {
    console.error('Failed to fetch users:', error);
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}
