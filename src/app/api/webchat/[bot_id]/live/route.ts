import type { NextRequest } from 'next/server';
import { chatKey, onChatChange } from '@/lib/chat/live';
import { trustedClientIp } from '@/lib/http/client-ip';
import { liveStream } from '@/lib/http/live-stream';
import { visitorOf } from '@/lib/webchat/visitor';
import { bearerToken } from '@/lib/webhook/verify-secret';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 访客的窗口开着时连着，自己的会话有变化就来取。只会知道自己的 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { bot_id: botId } = await params;
  const visitorId = visitorOf(botId, bearerToken(request.headers.get('authorization')));
  if (!visitorId) return Response.json({ error: 'visitor' }, { status: 401 });
  const mine = chatKey({ peerType: 'contact', peerId: visitorId });
  return liveStream(
    request,
    'visitor',
    [
      { key: `${botId}:${visitorId}`, max: 3 },
      // 一家公司、一个学校的人可能共用一个地址
      { key: trustedClientIp(request.headers), max: 30 },
    ],
    (tell) => onChatChange(botId, (chat) => chat === mine && tell('1')),
  );
}
