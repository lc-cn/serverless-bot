import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { storage } from '@/lib/persistence';
import { hashPassword } from '@/lib/auth';
import { reportOneAdConversion } from '@/lib/affiliate/postback';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { assertInstallMutationAllowed } from '@/lib/install/install-mutation-guard';
import { allowRegistration } from '@/lib/security/rate-limit';
import { SYSTEM_ROLES } from '@/types/auth';
import { isRelationalDatabaseConfigured } from '@/lib/data-layer';

const bodySchema = z.object({
  username: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/, 'username_alphanumeric'),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(120).optional(),
});

/** 凭安装密钥创建应急管理员，只在还没有管理员时可用 */
export async function POST(req: NextRequest) {
  if (!isRelationalDatabaseConfigured()) {
    return NextResponse.json({ error: 'database_not_configured' }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'validation_error', details: parsed.error.flatten() }, { status: 400 });
  }

  if (!(await allowRegistration(req.headers))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const { username, email, password, name } = parsed.data;
  const usernameNorm = username.trim().toLowerCase();
  const emailNorm = email.trim().toLowerCase();

  await storage.initializeRBAC();
  // 其他人的账号都在 ProfileHub 注册
  if (await storage.hasEmergencyAdmin()) {
    return NextResponse.json({ error: 'registration_disabled' }, { status: 403 });
  }
  if (assertInstallMutationAllowed(req)) {
    return NextResponse.json({ error: 'install_secret_required' }, { status: 403 });
  }

  if (await storage.getUserByUsername(usernameNorm)) {
    return NextResponse.json({ error: 'username_taken' }, { status: 409 });
  }
  if (await storage.getUserByEmail(emailNorm)) {
    return NextResponse.json({ error: 'email_taken' }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);

  try {
    const user = await storage.createUser({
      username: usernameNorm,
      email: emailNorm,
      name: name?.trim() || usernameNorm,
      passwordHash,
      roleIds: [SYSTEM_ROLES.SUPER_ADMIN.id],
      isActive: true,
    });

    void reportOneAdConversion({ userId: user.id, email: user.email });
    trackOneTrackServerEvent({
      event: 'auth_login',
      userId: user.id,
      properties: { method: 'password', is_new_user: true },
    });

    return NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        name: user.name,
        roleIds: user.roleIds,
      },
    });
  } catch (e) {
    console.error('[auth/register]', e);
    return NextResponse.json({ error: 'create_failed' }, { status: 500 });
  }
}
