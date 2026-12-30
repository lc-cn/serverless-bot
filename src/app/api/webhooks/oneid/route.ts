import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { parseOneIdEvent, type OneIdEvent, verifyOneIdSignature } from '@/lib/auth/oneid-webhook';
import { storage } from '@/lib/persistence';

const reply = (status: number, body: object) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * 哪些事件要让以前的登录失效：停用或删除，以及改密码、“退出所有应用”。
 * 停用的通知还没送到就恢复时，只会收到恢复，所以恢复也要重新登录
 */
const endsSessions = ({ event, data }: OneIdEvent) =>
  event === 'user.sessions.revoked' || (event === 'user.status.changed' && (data.status === 'disabled' || data.status === 'enabled'));

/** OneID 的用户事件 Webhook：只结束以前的登录，不停用账号，也不暂停机器人 */
export async function POST(req: NextRequest) {
  try {
    const { clientId, webhookSecret } = (await getAuthSettings()).providers.profilehub;
    if (!clientId?.trim() || !webhookSecret) {
      // 返回 503，对方会重试，补填密钥后不会漏掉
      console.error('[oneid] 还没有填写通知密钥，暂时不能处理用户事件');
      return reply(503, { error: 'not_configured' });
    }

    const rawBody = await req.text();
    if (!verifyOneIdSignature(webhookSecret, req.headers, rawBody)) {
      return reply(401, { error: 'invalid_signature' });
    }
    const event = parseOneIdEvent(rawBody);
    if (!event || event.client_id !== clientId.trim()) return reply(400, { error: 'invalid_request' });

    if (endsSessions(event)) {
      if (!event.sub) return reply(400, { error: 'invalid_request' });
      // 事件时间不会晚于发送时间，否则之后的正常登录也会失效
      const revokedAt = Math.min(event.occurred_at, Number(req.headers.get('x-oneid-timestamp')));
      // 没有对应用户也算成功；重复通知只保留最晚的时间
      await storage.revokeOAuthSessions('profilehub', event.sub, revokedAt);
    }
    // 测试通知等其他事件不需要处理，确认收到即可
    return reply(200, { ok: true });
  } catch (error) {
    console.error('[oneid] 处理用户事件失败', error);
    return reply(503, { error: 'temporarily_unavailable' });
  }
}
