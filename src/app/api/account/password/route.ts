import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { writeAuditLog } from '@/lib/audit';
import { hashPassword, verifyPassword } from '@/lib/auth/password-hash';
import { apiMessage } from '@/lib/i18n/api-message';
import { storage } from '@/lib/persistence';
import { allowPasswordLogin } from '@/lib/security/rate-limit';

const Body = z.object({ current: z.string().min(1).max(128), next: z.string().min(8).max(128) });

async function fail(status: number, key: string) {
  return NextResponse.json({ error: await apiMessage(key) }, { status });
}

/** 改自己的密码，要先输对现在的密码。没有密码的账号用其他方式登录，不在这里设置 */
export async function PUT(request: NextRequest) {
  const session = await auth();
  const user = session?.user?.id ? await storage.getUser(session.user.id) : null;
  if (!user?.isActive) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'account.passwordTooShort');
  const hash = await storage.getPasswordHash(user.id);
  if (!hash) return fail(400, 'account.noPassword');
  if (!(await allowPasswordLogin(request.headers, user.id))) return fail(429, 'tooManyRequests');
  if (!(await verifyPassword(parsed.data.current, hash))) return fail(400, 'account.wrongPassword');

  // 密码可能已经被别人知道，其他地方的登录一起退出；先退出再改，中途出错时可以重来
  await storage.revokeSessions(user.id);
  await storage.updateUser(user.id, { passwordHash: await hashPassword(parsed.data.next) });
  await writeAuditLog({
    actorUserId: user.id,
    action: 'user.password',
    entityType: 'user',
    entityId: user.id,
    payload: { self: true },
    request,
  });
  return NextResponse.json({ success: true });
}
