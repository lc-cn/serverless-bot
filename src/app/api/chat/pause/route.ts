import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { markHandled } from '@/lib/chat/waiting';
import { PAUSE_FOREVER, pauseChat, resumeChat } from '@/lib/bots/bot-settings';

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
  const { error, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  const peer = { peerType, peerId };
  if (paused) await pauseChat(bot!.id, peer, PAUSE_FOREVER);
  else {
    await resumeChat(bot!.id, peer);
    // 交还说明已经看过了
    await markHandled(bot!.id, peer).catch((e) => console.warn('[Chat] mark handled failed', e));
  }
  return NextResponse.json({ pausedUntil: paused ? PAUSE_FOREVER : null });
}
