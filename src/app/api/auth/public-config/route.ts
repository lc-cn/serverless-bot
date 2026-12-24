import { NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { signUpUsesProfilehub } from '@/lib/auth/auth-settings';
import { isRelationalDatabaseConfigured } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getSponsorPublicPayload } from '@/lib/sponsor-config';

/**
 * 登录页用：不暴露密钥，仅开关与数据库内是否已配置 OAuth 应用。
 */
export async function GET() {
  const settings = await getAuthSettings();
  const gh = settings.providers.github;
  const go = settings.providers.google;
  const gl = settings.providers.gitlab;
  const ph = settings.providers.profilehub;
  const pass = settings.providers.passkey;

  const githubConfigured = Boolean(gh.clientId?.trim() && gh.clientSecret?.trim());
  const googleConfigured = Boolean(go.clientId?.trim() && go.clientSecret?.trim());
  const gitlabConfigured = Boolean(gl.clientId?.trim() && gl.clientSecret?.trim());

  const profilehubConfigured = Boolean(
    ph.clientId?.trim() && ph.clientSecret?.trim() && ph.baseUrl?.trim()
  );

  const sponsor = getSponsorPublicPayload();

  return NextResponse.json({
    registrationEnabled: settings.registrationEnabled,
    needsFirstAdmin: isRelationalDatabaseConfigured() && !(await storage.hasActiveSuperAdmin()),
    passwordLoginEnabled: true,
    signUpUsesProfilehub: signUpUsesProfilehub(settings),
    github: {
      enabled: gh.enabled && githubConfigured,
      allowBind: gh.allowBind,
      allowSignup: gh.allowSignup,
    },
    google: {
      enabled: go.enabled && googleConfigured,
      allowBind: go.allowBind,
      allowSignup: go.allowSignup,
    },
    gitlab: {
      enabled: gl.enabled && gitlabConfigured,
      allowBind: gl.allowBind,
      allowSignup: gl.allowSignup,
    },
    profilehub: {
      enabled: ph.enabled && profilehubConfigured,
      allowBind: ph.allowBind,
      allowSignup: ph.allowSignup,
    },
    passkey: {
      enabled: pass.enabled,
      allowBind: pass.allowBind,
      allowSignup: pass.allowSignup,
    },
    databaseConfigured: isRelationalDatabaseConfigured(),
    sponsor: {
      enabled: sponsor.enabled,
      primaryUrl: sponsor.primaryUrl,
      links: sponsor.links,
    },
  });
}
