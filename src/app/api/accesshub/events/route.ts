import { NextRequest, NextResponse } from 'next/server';
import { recordPurchaseEvent, verifyEventSignature } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';

const reply = (status: number, body: object) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** AccessHub 推送的购买和撤销事件。返回非 2xx 时它会重试，之后还有定时读取补上 */
export async function POST(req: NextRequest) {
  const body = await req.text();
  try {
    const { enabled, signingSecret } = await getAccessHubSettings();
    if (!enabled || !signingSecret) return reply(503, { error: 'not_configured' });
    if (!verifyEventSignature(signingSecret, req.headers, body)) {
      return reply(401, { error: 'invalid_signature' });
    }
    let event: unknown;
    try {
      event = JSON.parse(body);
    } catch {
      return reply(400, { error: 'invalid_event' });
    }
    if ((await recordPurchaseEvent(event)) === 'invalid') return reply(400, { error: 'invalid_event' });
    return reply(200, { ok: true });
  } catch (error) {
    console.error('[accesshub] 处理购买事件失败', error);
    return reply(503, { error: 'temporarily_unavailable' });
  }
}
