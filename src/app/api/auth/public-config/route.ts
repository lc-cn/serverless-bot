import { NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { DEFAULT_AUTH_SETTINGS, profilehubReady } from '@/lib/auth/auth-settings';
import { isRelationalDatabaseConfigured } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getSponsorPublicPayload } from '@/lib/sponsor-config';

/**
 * 登录页用：不暴露密钥，只说明 ProfileHub 能不能用、有没有管理员。
 */
export async function GET() {
  // 设置读不出来时登录页仍要显示应急入口
  const settings = await getAuthSettings().catch((e) => {
    console.error('[auth/public-config] 读取认证设置失败', e instanceof Error ? e.message : e);
    return DEFAULT_AUTH_SETTINGS;
  });
  const sponsor = getSponsorPublicPayload();

  return NextResponse.json({
    registrationEnabled: settings.registrationEnabled,
    needsFirstAdmin: isRelationalDatabaseConfigured() && !(await storage.hasEmergencyAdmin()),
    profilehub: { enabled: profilehubReady(settings.providers.profilehub) },
    databaseConfigured: isRelationalDatabaseConfigured(),
    sponsor: {
      enabled: sponsor.enabled,
      primaryUrl: sponsor.primaryUrl,
      links: sponsor.links,
    },
  });
}
