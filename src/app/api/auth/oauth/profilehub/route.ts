import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { isEmergencyAdmin } from '@/lib/auth/admin';
import { storage } from '@/lib/persistence';

export async function DELETE() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const accounts = await storage.listOAuthAccountsForUser(session.user.id);
  const linked = accounts.find((a) => a.provider === 'profilehub');
  if (!linked) {
    return NextResponse.json({ error: 'not_linked' }, { status: 404 });
  }

  // 其他人只能用 ProfileHub 登录，解除后就进不来了
  if (!(await isEmergencyAdmin(session.user.id))) {
    return NextResponse.json({ error: 'only_sign_in_method' }, { status: 403 });
  }

  await storage.unlinkOAuthAccount(linked.id, session.user.id);
  return NextResponse.json({ ok: true });
}
