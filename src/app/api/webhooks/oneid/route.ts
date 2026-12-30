import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { parseOneIdEvent, verifyOneIdSignature } from '@/lib/auth/oneid-webhook';
import { storage } from '@/lib/persistence';

const reply = (status: number, body: object) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** OneID 的用户事件 Webhook：账号停用或删除时，让该用户已有的会话失效 */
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

    if (event.event === 'user.status.changed' && event.data.status === 'disabled') {
      if (!event.sub) return reply(400, { error: 'invalid_request' });
      // 事件时间不会晚于发送时间，否则之后的正常登录也会失效
      const revokedAt = Math.min(event.occurred_at, Number(req.headers.get('x-oneid-timestamp')));
      // 没有对应用户也算成功；重复通知只保留最晚的时间
      await storage.revokeOAuthSessions('profilehub', event.sub, revokedAt);
    }
    // 测试通知、恢复账号等其他事件不需要处理，确认收到即可
    return reply(200, { ok: true });
  } catch (error) {
    console.error('[oneid] 处理用户事件失败', error);
    return reply(503, { error: 'temporarily_unavailable' });
  }
}
