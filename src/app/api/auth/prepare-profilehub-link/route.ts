import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { PROFILEHUB_LINK_COOKIE, PROFILEHUB_LINK_MAX_AGE, signProfilehubLink } from '@/lib/auth/oauth-link-cookie';
import { auth, getAuthSettings, profilehubReady } from '@/lib/auth';

export async function POST() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const settings = await getAuthSettings();
  if (!profilehubReady(settings.providers.profilehub)) {
    return NextResponse.json({ error: 'profilehub_disabled' }, { status: 403 });
  }

  const jar = await cookies();
  jar.set(PROFILEHUB_LINK_COOKIE, signProfilehubLink(session.user.id), {
    httpOnly: true,
    maxAge: PROFILEHUB_LINK_MAX_AGE,
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  });

  return NextResponse.json({ ok: true });
}
