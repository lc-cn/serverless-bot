import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { PAUSE_FOREVER, pauseChat, resumeChat } from '@/lib/bots/bot-settings';
import { giveBackChat, releaseChat } from '@/lib/bots/members';
import { forgetCalled } from '@/lib/chat/call-owner';
import { markHandled, REASONS, restoreWaiting } from '@/lib/chat/waiting';

const Body = z.object({
  bot_id: z.string().min(1),
  peer_id: z.string().min(1).max(128),
  peer_type: z.enum(['contact', 'group']),
  /** 点错了，恢复成原来的样子 */
  undo: z.object({ reason: z.enum([...REASONS, 'new']), paused_until: z.number().int().max(PAUSE_FOREVER).nullable(), since: z.number().int().positive().nullish(), assignee: z.string().max(128).nullish() }).optional(),
});

/** 不用回了，从“等你回复”里去掉，停着的机器人也接着回；对方再说话时照常重新判断 */
export async function PUT(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id and peer_type required' }, { status: 400 });
  const { error, bot } = await apiRequireChatAccess(parsed.data.bot_id, 'write');
  if (error) return error;
  const peer = { peerType: parsed.data.peer_type, peerId: parsed.data.peer_id };
  const { undo } = parsed.data;
  if (undo) {
    await restoreWaiting(bot!.id, peer, undo.reason === 'new' ? null : undo.reason, undo.since ?? undefined);
    if (undo.paused_until && undo.paused_until > Date.now()) await pauseChat(bot!.id, peer, undo.paused_until);
    if (undo.assignee) await giveBackChat(bot!, peer, undo.assignee);
    return NextResponse.json({ success: true });
  }
  await releaseChat(bot!.id, peer);
  await resumeChat(bot!.id, peer);
  await forgetCalled(bot!.id, peer);
  // 还没执行数据库迁移时没有这张表，不影响机器人接着回
  await markHandled(bot!.id, peer).catch((e) => console.warn('[Chat] mark handled failed', e));
  return NextResponse.json({ success: true });
}
