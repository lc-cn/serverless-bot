import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** 定长比较，避免通过响应时间逐位猜出密钥 */
export function secretEquals(provided: string | null | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function bearerToken(authorization: string | null | undefined): string | undefined {
  return authorization?.replace(/^Bearer\s+/i, '').trim() || undefined;
}

/** OneBot 11 标准签名：`X-Signature: sha1=<HMAC-SHA1(secret, 原始请求体)>` */
export function verifyOneBotSignature(
  signature: string | null | undefined,
  secret: string,
  rawBody: string,
): boolean {
  if (!signature) return false;
  const expected = `sha1=${createHmac('sha1', secret).update(rawBody, 'utf8').digest('hex')}`;
  return secretEquals(signature.trim().toLowerCase(), expected);
}

/** 未配置密钥时一律拒绝：否则任何知道地址的人都能伪造事件 */
export function rejectMissingSecret(platform: string, field: string): false {
  console.error(`[${platform}] 机器人未配置「${field}」，已拒绝 Webhook 请求`);
  return false;
}
