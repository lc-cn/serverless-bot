import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { assignChat, listTeam } from '@/lib/bots/members';

const Body = z.object({
  bot_id: z.string().min(1),
  peer_id: z.string().min(1).max(128),
  peer_type: z.enum(['contact', 'group']),
  /** 空表示不归谁 */
  user_id: z.string().max(128).nullable(),
});

/** 把会话交给某个同事 */
export async function PUT(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id, peer_type and user_id required' }, { status: 400 });
  const { bot_id, peer_id: peerId, peer_type: peerType, user_id: userId } = parsed.data;
  const { error, bot } = await apiRequireChatAccess(bot_id, 'write');
  if (error) return error;
  if (userId && !(await listTeam(bot!)).some((m) => m.id === userId)) return NextResponse.json({ error: 'not in the team' }, { status: 400 });
  await assignChat(bot!.id, { peerType, peerId }, userId);
  return NextResponse.json({ success: true });
}
