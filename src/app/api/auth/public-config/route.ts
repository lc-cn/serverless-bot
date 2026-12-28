import { NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { profilehubReady } from '@/lib/auth/auth-settings';
import { isRelationalDatabaseConfigured } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getSponsorPublicPayload } from '@/lib/sponsor-config';

/**
 * 登录页用：不暴露密钥，只说明 ProfileHub 能不能用、有没有管理员。
 */
export async function GET() {
  const settings = await getAuthSettings();
  const sponsor = getSponsorPublicPayload();

  return NextResponse.json({
    registrationEnabled: settings.registrationEnabled,
    needsFirstAdmin: isRelationalDatabaseConfigured() && !(await storage.hasActiveSuperAdmin()),
    profilehub: { enabled: profilehubReady(settings.providers.profilehub) },
    databaseConfigured: isRelationalDatabaseConfigured(),
    sponsor: {
      enabled: sponsor.enabled,
      primaryUrl: sponsor.primaryUrl,
      links: sponsor.links,
    },
  });
}
