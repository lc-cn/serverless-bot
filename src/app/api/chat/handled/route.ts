import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { markHandled } from '@/lib/chat/waiting';

const Body = z.object({
  bot_id: z.string().min(1),
  peer_id: z.string().min(1).max(128),
  peer_type: z.enum(['contact', 'group']),
});

/** 不用回了，从“等你回复”里去掉；对方再说话时照常重新判断 */
export async function PUT(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id and peer_type required' }, { status: 400 });
  const { error, bot } = await apiRequireBotAccess(parsed.data.bot_id, 'write');
  if (error) return error;
  await markHandled(bot!.id, { peerType: parsed.data.peer_type, peerId: parsed.data.peer_id });
  return NextResponse.json({ success: true });
}
