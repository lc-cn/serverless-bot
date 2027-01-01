import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { getCommunity } from '@/lib/groups/communities';
import { deleteMemberData } from '@/lib/groups/members';
import { deleteCommunityRecords } from '@/lib/groups/purge';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

const Body = z.object({ communityId: z.string().min(1).max(128), userId: z.string().min(1).max(200).optional() });

/** 删掉一个群的记录，或者群里一个人的 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  const { communityId, userId } = body.data;
  if (!(await getCommunity(bot!.id, communityId))) return NextResponse.json({ error: await apiMessage('groups.missing') }, { status: 404 });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  if (userId) await deleteMemberData(bot!, communityId, userId);
  else await deleteCommunityRecords(bot!, communityId);
  // 人家要求删掉的，操作记录里也不能留着编号
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'groups-data', communityId, member: Boolean(userId) }, request });
  return NextResponse.json({ ok: true });
}
