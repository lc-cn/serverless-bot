import { NextResponse } from 'next/server';
import { assertInstallMutationAllowed } from '@/lib/install/install-mutation-guard';
import { encryptStoredCredentials } from '@/lib/persistence/encrypt-credentials';

/** 用当前密钥加密已保存的凭据。升级或更换 CREDENTIALS_ENCRYPTION_KEY 后执行一次，可重复执行 */
export async function POST(request: Request) {
  const denied = assertInstallMutationAllowed(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ ok: true, ...(await encryptStoredCredentials()) });
  } catch (error) {
    console.error('[install/encrypt-credentials]', error);
    return NextResponse.json({ error: 'encrypt_failed' }, { status: 500 });
  }
}
