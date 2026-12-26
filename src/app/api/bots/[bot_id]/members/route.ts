import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { cancelInvite, createInvite, getInviteExpiry, listMembers } from '@/lib/bots/members';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

/** 只有机器人的主人能请人、去掉人 */
async function requireOwner(params: Route['params']) {
  const access = await apiRequireBotAccess((await params).bot_id, 'write');
  if (access.error) return access;
  if (access.bot!.ownerId === access.session!.user.id) return access;
  return { ...access, error: NextResponse.json({ error: await apiMessage('quickStart.notOwner') }, { status: 403 }) };
}

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await requireOwner(params);
  if (error) return error;
  const [members, inviteUntil] = await Promise.all([listMembers(bot!.id), getInviteExpiry(bot!.id)]);
  return NextResponse.json({ members, inviteUntil });
}

/** 换一条新的邀请链接，只在这时给出 */
export async function POST(request: NextRequest, { params }: Route) {
  const { error, bot, session } = await requireOwner(params);
  if (error) return error;
  const { token, expiresAt } = await createInvite(bot!.id);
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.invite', entityType: 'bot', entityId: bot!.id, payload: {}, request });
  return NextResponse.json({ token, inviteUntil: expiresAt });
}

/** 邀请链接作废，已经加入的人不受影响 */
export async function DELETE(_request: NextRequest, { params }: Route) {
  const { error, bot } = await requireOwner(params);
  if (error) return error;
  await cancelInvite(bot!.id);
  return NextResponse.json({ success: true });
}
