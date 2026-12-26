import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { claimChat, releaseChat } from '@/lib/bots/members';
import { forgetCalled } from '@/lib/chat/call-owner';
import { listThreads } from '@/lib/chat/threads';
import { clearWaiting, markHandled, markWaiting } from '@/lib/chat/waiting';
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
  const { error, bot, session } = await apiRequireChatAccess(bot_id, 'write');
  if (error) return error;
  const peer = { peerType, peerId };
  /** 停着的时候对方说了话，到交还时还没人回 */
  let unanswered = false;
  if (paused) {
    await pauseChat(bot!.id, peer, PAUSE_FOREVER);
    await claimChat(bot!, peer, session!.user.id);
  } else {
    await releaseChat(bot!.id, peer);
    await resumeChat(bot!.id, peer);
    await forgetCalled(bot!.id, peer);
    const thread = (await listThreads(bot!).catch(() => [])).find((x) => x.type === peerType && x.id === peerId);
    unanswered = peerType === 'contact' && thread?.last.from === 'them' && thread.waiting !== null;
    if (unanswered) {
      // 机器人不会补答，留在“等你回复”里
      await clearWaiting(bot!.id, peer);
      await markWaiting(bot!.id, peer, 'missed');
    } else await markHandled(bot!.id, peer).catch((e) => console.warn('[Chat] mark handled failed', e));
  }
  return NextResponse.json({ pausedUntil: paused ? PAUSE_FOREVER : null, unanswered });
}
