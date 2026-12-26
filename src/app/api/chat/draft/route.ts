import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { draftReply, findBrain } from '@/lib/customers/assistant';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowAiRequest } from '@/lib/security/rate-limit';

export const maxDuration = 60;

const Body = z.object({
  bot_id: z.string().min(1),
  peer_id: z.string().min(1).max(128),
  peer_type: z.enum(['contact', 'group']),
  call_name: z.string().max(100).optional(),
  style: z.enum(['shorter', 'longer']).optional(),
  previous: z.string().max(4000).optional(),
});

/** 帮主人拟一条回复，只返回文字，不会发给对方 */
export async function POST(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id and peer_type required' }, { status: 400 });
  const { bot_id, peer_id, peer_type, call_name, style, previous } = parsed.data;
  const { error, bot } = await apiRequireChatAccess(bot_id, 'write');
  if (error) return error;
  const brain = await findBrain(bot!);
  if (!brain) return NextResponse.json({ error: await apiMessage('customer.noAi') }, { status: 400 });
  if (!(await allowAiRequest(bot!.ownerId!))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  try {
    return NextResponse.json(await draftReply(bot!, brain, { peerType: peer_type, peerId: peer_id }, { callName: call_name, style, previous }));
  } catch (e) {
    console.warn('[Chat] draft failed', e);
    return NextResponse.json({ error: await apiMessage('customer.aiFailed', { reason: e instanceof Error ? e.message.slice(0, 200) : '' }) }, { status: 502 });
  }
}
