import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { coversAll } from '@/lib/auth/role-guard';
import { apiMessage } from '@/lib/i18n/api-message';
import { writeAuditLog } from '@/lib/audit';

interface Params {
  params: Promise<{ id: string }>;
}

// 获取单个角色
export async function GET(request: NextRequest, { params }: Params) {
  const { error, session } = await apiRequirePermission('roles:read');
  if (error) return error;

  const { id } = await params;

  try {
    const role = await storage.getRole(id);
    if (!role) {
      return NextResponse.json({ error: 'Role not found' }, { status: 404 });
    }

    return NextResponse.json({ role });
  } catch (error) {
    console.error('Failed to fetch role:', error);
    return NextResponse.json({ error: 'Failed to fetch role' }, { status: 500 });
  }
}

// 更新角色
export async function PUT(request: NextRequest, { params }: Params) {
  const { error, session } = await apiRequirePermission('roles:update');
  if (error) return error;

  const { id } = await params;

  try {
    const role = await storage.getRole(id);
    if (!role) {
      return NextResponse.json({ error: 'Role not found' }, { status: 404 });
    }

    // 内置角色的权限随版本更新，手动改了也会被还原
    if (role.isSystem) {
      return NextResponse.json({ error: await apiMessage('roleGuard.systemRole') }, { status: 400 });
    }

    const body = await request.json();
    const { name, description, permissions } = body;
    if (!coversAll(session!.user.permissions, [...role.permissions, ...(permissions ?? [])])) {
      return NextResponse.json({ error: await apiMessage('roleGuard.rolesTooHigh') }, { status: 403 });
    }

    const updates: Record<string, unknown> = {};
    if (name !== undefined) updates.name = name;
    if (description !== undefined) updates.description = description;
    if (permissions !== undefined) updates.permissions = permissions;

    const updated = await storage.updateRole(id, updates);

    return NextResponse.json({ role: updated });
  } catch (error) {
    console.error('Failed to update role:', error);
    return NextResponse.json({ error: 'Failed to update role' }, { status: 500 });
  }
}

// 删除角色
export async function DELETE(request: NextRequest, { params }: Params) {
  const { error, session } = await apiRequirePermission('roles:delete');
  if (error) return error;

  const { id } = await params;

  try {
    const role = await storage.getRole(id);
    if (!role) {
      return NextResponse.json({ error: 'Role not found' }, { status: 404 });
    }

    if (role.isSystem) {
      return NextResponse.json({ error: await apiMessage('roleGuard.systemRole') }, { status: 400 });
    }
    if (!coversAll(session!.user.permissions, role.permissions)) {
      return NextResponse.json({ error: await apiMessage('roleGuard.rolesTooHigh') }, { status: 403 });
    }

    const success = await storage.deleteRole(id);
    if (!success) {
      return NextResponse.json({ error: 'Failed to delete role' }, { status: 500 });
    }

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'role.delete',
      entityType: 'role',
      entityId: id,
      request,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete role:', error);
    return NextResponse.json({ error: 'Failed to delete role' }, { status: 500 });
  }
}
