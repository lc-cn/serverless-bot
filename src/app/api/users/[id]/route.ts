import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { hasEmergencyAdmin, isEmergencyAdmin } from '@/lib/auth/admin';
import { apiMessage } from '@/lib/i18n/api-message';
import { writeAuditLog } from '@/lib/audit';
import { removeAccount } from '@/lib/bots/remove-bot';

interface Params {
  params: Promise<{ id: string }>;
}

/** 不能停用或删除自己，也不能弄没最后一个应急管理员 */
async function refuse(actorId: string, id: string): Promise<NextResponse | null> {
  const reason = actorId === id ? 'self' : (await isEmergencyAdmin(id)) && !(await hasEmergencyAdmin(id)) ? 'lastEmergencyAdmin' : null;
  return reason && NextResponse.json({ error: await apiMessage(`userGuard.${reason}`) }, { status: 403 });
}

// 启用或停用。名称、邮箱和角色都以 ProfileHub 为准
export async function PUT(request: NextRequest, { params }: Params) {
  const { error, session } = await apiRequirePermission('users:update');
  if (error) return error;

  const { id } = await params;

  try {
    const user = await storage.getUser(id);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const { isActive } = (await request.json()) as { isActive?: unknown };
    if (typeof isActive !== 'boolean') return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    const refused = isActive ? null : await refuse(session!.user.id, id);
    if (refused) return refused;

    await storage.updateUser(id, { isActive });

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'user.update',
      entityType: 'user',
      entityId: id,
      payload: { isActive },
      request,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to update user:', error);
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
  }
}

// 删除用户
export async function DELETE(request: NextRequest, { params }: Params) {
  const { error, session } = await apiRequirePermission('users:delete');
  if (error) return error;

  const { id } = await params;

  try {
    const user = await storage.getUser(id);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    const refused = await refuse(session!.user.id, id);
    if (refused) return refused;

    const success = await removeAccount(id);
    if (!success) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'user.delete',
      entityType: 'user',
      entityId: id,
      request,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete user:', error);
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}
