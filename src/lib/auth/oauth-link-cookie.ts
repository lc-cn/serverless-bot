import { createHmac, timingSafeEqual } from 'node:crypto';

export const LINK_OAUTH_COOKIES = {
  github: 'oauth_link_github_uid',
  google: 'oauth_link_google_uid',
  gitlab: 'oauth_link_gitlab_uid',
} as const;

export type LinkableProvider = keyof typeof LINK_OAUTH_COOKIES;

export const LINK_COOKIE_MAX_AGE = 600;

function sign(payload: string): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (!secret) throw new Error('绑定第三方账号需要设置 NEXTAUTH_SECRET');
  return createHmac('sha256', secret).update(`oauth-link:${payload}`).digest('base64url');
}

/** 签名内容包含平台、用户和过期时间，不能换平台或换用户使用 */
export function signLinkCookie(
  provider: LinkableProvider,
  userId: string,
  now = Date.now()
): string {
  const expires = Math.floor(now / 1000) + LINK_COOKIE_MAX_AGE;
  const payload = `v1.${provider}.${expires}.${Buffer.from(userId).toString('base64url')}`;
  return `${payload}.${sign(payload)}`;
}

/** 返回要绑定的用户编号；签名不对、平台不符或已过期时返回 null */
export function verifyLinkCookie(
  provider: LinkableProvider,
  value: string | undefined,
  now = Date.now()
): string | null {
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1' || parts[1] !== provider) return null;
  const expected = Buffer.from(sign(parts.slice(0, 4).join('.')));
  const actual = Buffer.from(parts[4]);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (!(Number(parts[2]) > now / 1000)) return null;
  return Buffer.from(parts[3], 'base64url').toString() || null;
}
