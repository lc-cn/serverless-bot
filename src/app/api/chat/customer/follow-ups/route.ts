import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { canPush } from '@/lib/bots/platform-abilities';
import { FOLLOW_UP_LIMITS, listFollowUps, planByOwner, removeFollowUp } from '@/lib/follow-ups/store';
import { apiMessage } from '@/lib/i18n/api-message';

const Peer = z.object({ bot_id: z.string().min(1), peer_id: z.string().min(1).max(128) });
const Plan = Peer.extend({
  action: z.enum(['send', 'remind']),
  text: z.string().trim().min(1).max(FOLLOW_UP_LIMITS.chars),
  due_at: z.number().int(),
  /** 对方先来说话了，也照样发 */
  keeps: z.boolean().default(false),
});

const list = async (botId: string, peerId: string) => NextResponse.json({ followUps: await listFollowUps(botId, peerId) });

/** 约好到时候发给他一句话，或提醒主人 */
export async function POST(request: NextRequest) {
  const parsed = Plan.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('customer.followUpIncomplete') }, { status: 400 });
  const { bot_id, peer_id: peerId, action, text, due_at: dueAt, keeps } = parsed.data;
  const { error, bot } = await apiRequireChatAccess(bot_id, 'write', { peerType: 'contact', peerId });
  if (error) return error;
  if (action === 'send' && !canPush(bot!.platform)) return NextResponse.json({ error: await apiMessage('customer.cannotPush') }, { status: 400 });
  if (dueAt <= Date.now()) return NextResponse.json({ error: await apiMessage('schedule.past') }, { status: 400 });
  if (dueAt > Date.now() + FOLLOW_UP_LIMITS.days * 86_400_000) return NextResponse.json({ error: await apiMessage('customer.tooFar') }, { status: 400 });
  if (!(await planByOwner({ botId: bot!.id, peerId, action, text, dueAt, keeps }))) return NextResponse.json({ error: await apiMessage('customer.tooManyFollowUps') }, { status: 403 });
  return list(bot!.id, peerId);
}

export async function DELETE(request: NextRequest) {
  const parsed = Peer.extend({ id: z.string().min(1).max(64) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id, peer_id and id required' }, { status: 400 });
  const { error, bot } = await apiRequireChatAccess(parsed.data.bot_id, 'write');
  if (error) return error;
  await removeFollowUp(bot!.id, parsed.data.peer_id, parsed.data.id);
  return list(bot!.id, parsed.data.peer_id);
}
