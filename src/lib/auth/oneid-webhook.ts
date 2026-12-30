import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { secretEquals } from '@/lib/webhook/verify-secret';

const MAX_SKEW_SEC = 5 * 60;

const eventSchema = z.object({
  event: z.string().min(1),
  client_id: z.string(),
  sub: z.string().min(1).optional(),
  occurred_at: z.number().int().positive(),
  data: z.record(z.string(), z.unknown()),
});

export type OneIdEvent = z.infer<typeof eventSchema>;

/** 签名为 HMAC-SHA256(secret, `${时间戳}.${原始请求体}`)，时间戳每次重试都会更新 */
export function verifyOneIdSignature(secret: string, headers: Headers, rawBody: string): boolean {
  const timestamp = headers.get('x-oneid-timestamp') ?? '';
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SEC) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;
  return secretEquals(headers.get('x-oneid-signature-256'), expected);
}

/** 格式不对时返回 null */
export function parseOneIdEvent(rawBody: string): OneIdEvent | null {
  try {
    return eventSchema.safeParse(JSON.parse(rawBody)).data ?? null;
  } catch {
    return null;
  }
}
