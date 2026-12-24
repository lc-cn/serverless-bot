import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { verifyPassword } from '@/lib/auth/password-hash';
import { writeAuditLog } from '@/lib/audit';
import { removeAccount } from '@/lib/bots/remove-bot';
import { apiMessage } from '@/lib/i18n/api-message';
import { storage } from '@/lib/persistence';
import { allowPasswordLogin } from '@/lib/security/rate-limit';

async function fail(status: number, key: string) {
  return NextResponse.json({ error: await apiMessage(key) }, { status });
}

/** 注销自己的账号。有密码的账号要再输一次密码，其他账号输入自己的名称确认 */
export async function DELETE(request: NextRequest) {
  const session = await auth();
  const user = session?.user?.id ? await storage.getUser(session.user.id) : null;
  if (!user?.isActive) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { confirm?: unknown } | null;
  const confirm = typeof body?.confirm === 'string' ? body.confirm : '';
  const hash = await storage.getPasswordHash(user.id);
  if (hash) {
    if (!(await allowPasswordLogin(request.headers, user.id))) return fail(429, 'tooManyRequests');
    if (!(await verifyPassword(confirm, hash))) return fail(400, 'account.wrongPassword');
  } else if (confirm.trim() !== user.name.trim()) {
    return fail(400, 'account.wrongName');
  }

  if (user.roleIds.includes('super_admin')) {
    const others = (await storage.getUsers()).some(
      (u) => u.id !== user.id && u.isActive && u.roleIds.includes('super_admin'),
    );
    if (!others) return fail(403, 'roleGuard.lastSuperAdmin');
  }

  const removed = await removeAccount(user.id).catch((e) => {
    console.error('[DELETE /api/account]', e);
    return false;
  });
  if (!removed) return fail(500, 'account.failed');
  await writeAuditLog({
    actorUserId: user.id,
    action: 'user.delete',
    entityType: 'user',
    entityId: user.id,
    payload: { self: true },
    request,
  });
  return NextResponse.json({ success: true });
}
