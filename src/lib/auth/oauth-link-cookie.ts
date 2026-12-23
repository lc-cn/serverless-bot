import { createHmac } from 'node:crypto';
import { secretEquals } from '@/lib/webhook/verify-secret';

export type OauthProviderId = 'github' | 'google' | 'gitlab' | 'profilehub';

export const OAUTH_LINK_MAX_AGE = 600;

export function oauthLinkCookieName(provider: OauthProviderId): string {
  return `oauth_link_${provider}_uid`;
}

function mac(provider: OauthProviderId, expires: string, userId: string): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim();
  if (!secret) throw new Error('缺少 NEXTAUTH_SECRET，无法绑定第三方账号');
  return createHmac('sha256', secret)
    .update(`oauth-link\n${provider}\n${expires}\n${userId}`)
    .digest('base64url');
}

/** 记住「正在给哪个账号绑定」，带签名和有效期，浏览器不能改成别人的账号 */
export function signOAuthLink(provider: OauthProviderId, userId: string, now = Date.now()): string {
  const expires = String(now + OAUTH_LINK_MAX_AGE * 1000);
  return `${expires}.${mac(provider, expires, userId)}.${userId}`;
}

export function verifyOAuthLink(
  provider: OauthProviderId,
  value: string | undefined,
  now = Date.now(),
): string | null {
  const [, expires, sig, userId] = value?.match(/^(\d+)\.([\w-]+)\.(.+)$/) ?? [];
  if (!userId || Number(expires) < now) return null;
  return secretEquals(sig, mac(provider, expires, userId)) ? userId : null;
}
