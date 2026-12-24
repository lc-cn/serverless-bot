import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { storage } from '@/lib/persistence';
import { getAuthSettings } from '@/lib/auth';
import { signUpUsesProfilehub } from '@/lib/auth/auth-settings';
import { hashPassword } from '@/lib/auth';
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
  const settings = await getAuthSettings();
  const needsFirstAdmin = !(await storage.hasActiveSuperAdmin());
  if (needsFirstAdmin) {
    if (assertInstallMutationAllowed(req)) {
      return NextResponse.json({ error: 'install_secret_required' }, { status: 403 });
    }
  } else if (!settings.registrationEnabled) {
    return NextResponse.json({ error: 'registration_disabled' }, { status: 403 });
  } else if (signUpUsesProfilehub(settings)) {
    return NextResponse.json({ error: 'use_profilehub' }, { status: 403 });
  }

  if (await storage.getUserByUsername(usernameNorm)) {
    return NextResponse.json({ error: 'username_taken' }, { status: 409 });
  }
  if (await storage.getUserByEmail(emailNorm)) {
    return NextResponse.json({ error: 'email_taken' }, { status: 409 });
  }

  const roleIds = needsFirstAdmin ? [SYSTEM_ROLES.SUPER_ADMIN.id] : [SYSTEM_ROLES.MEMBER.id];
  const passwordHash = await hashPassword(password);

  try {
    const user = await storage.createUser({
      username: usernameNorm,
      email: emailNorm,
      name: name?.trim() || usernameNorm,
      passwordHash,
      roleIds,
      isActive: true,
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
