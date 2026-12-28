import { createHmac } from 'node:crypto';
import { secretEquals } from '@/lib/webhook/verify-secret';

export const PROFILEHUB_LINK_COOKIE = 'oauth_link_profilehub_uid';
export const PROFILEHUB_LINK_MAX_AGE = 600;

function mac(expires: string, userId: string): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim();
  if (!secret) throw new Error('缺少 NEXTAUTH_SECRET，无法绑定 ProfileHub 账号');
  return createHmac('sha256', secret)
    .update(`oauth-link\nprofilehub\n${expires}\n${userId}`)
    .digest('base64url');
}

/** 记住「正在给哪个账号绑定」，带签名和有效期，浏览器不能改成别人的账号 */
export function signProfilehubLink(userId: string, now = Date.now()): string {
  const expires = String(now + PROFILEHUB_LINK_MAX_AGE * 1000);
  return `${expires}.${mac(expires, userId)}.${userId}`;
}

export function verifyProfilehubLink(value: string | undefined, now = Date.now()): string | null {
  const [, expires, sig, userId] = value?.match(/^(\d+)\.([\w-]+)\.(.+)$/) ?? [];
  if (!userId || Number(expires) < now) return null;
  return secretEquals(sig, mac(expires, userId)) ? userId : null;
}
