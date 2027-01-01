import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { claimChat } from '@/lib/bots/members';
import { handBack } from '@/lib/chat/hand-back';
import { PAUSE_FOREVER, pauseChat } from '@/lib/bots/bot-settings';

const Body = z.object({
  bot_id: z.string().min(1),
  peer_id: z.string().min(1).max(128),
  peer_type: z.enum(['contact', 'group']),
  paused: z.boolean(),
});

/** 人工接手一个会话，或把它交还给自动回复 */
export async function PUT(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id, peer_type and paused required' }, { status: 400 });
  const { bot_id, peer_id: peerId, peer_type: peerType, paused } = parsed.data;
  const { error, bot, session } = await apiRequireChatAccess(bot_id, 'write');
  if (error) return error;
  const peer = { peerType, peerId };
  /** 停着的时候对方说了话，到交还时还没人回 */
  let unanswered = false;
  if (paused) {
    await pauseChat(bot!.id, peer, PAUSE_FOREVER);
    await claimChat(bot!, peer, session!.user.id);
  } else {
    unanswered = await handBack(bot!, peer);
  }
  return NextResponse.json({ pausedUntil: paused ? PAUSE_FOREVER : null, unanswered });
}
