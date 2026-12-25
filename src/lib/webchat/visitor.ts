import { createHmac, randomBytes } from 'node:crypto';
import { secretEquals } from '@/lib/webhook/verify-secret';

/** 打开网页聊天的人不用登录，浏览器里存一张带签名的凭证，凭它收发自己的消息 */

function mac(what: 'visitor' | 'body', botId: string, value: string): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim();
  if (!secret) throw new Error('缺少 NEXTAUTH_SECRET，无法使用网页聊天');
  return createHmac('sha256', secret).update(`webchat-${what}\n${botId}\n${value}`).digest('base64url');
}

export function newVisitor(botId: string): string {
  const id = `w${randomBytes(12).toString('hex')}`;
  return `${id}.${mac('visitor', botId, id)}`;
}

/** 凭证没问题时返回访客编号；别的机器人发的凭证不认 */
export function visitorOf(botId: string, token: string | null | undefined): string | null {
  const [id, signature, more] = (token ?? '').split('.');
  if (!/^w[0-9a-f]{24}$/.test(id) || more !== undefined) return null;
  return secretEquals(signature, mac('visitor', botId, id)) ? id : null;
}

/** 接收地址是公开的，只处理我们自己的接口核对过再转过去的消息 */
export const signBody = (botId: string, body: string) => mac('body', botId, body);
