import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireAuth, apiRequireBotAccess } from '@/lib/auth/permissions';
import { cancelInvite, isMember, listMembers, removeMember } from '@/lib/bots/members';
import { apiMessage } from '@/lib/i18n/api-message';

/** 主人去掉一位同事，或同事自己退出 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ bot_id: string; user_id: string }> }) {
  const { bot_id: botId, user_id: userId } = await params;
  const gate = await apiRequireAuth();
  if (gate.error) return gate.error;
  const me = gate.session!.user.id;
  if (userId !== me || !(await isMember(botId, me))) {
    const { error, bot } = await apiRequireBotAccess(botId, 'write');
    if (error) return error;
    if (bot!.ownerId !== me) return NextResponse.json({ error: await apiMessage('quickStart.notOwner') }, { status: 403 });
  }
  // 被去掉的人手里可能还有邀请链接，一起作废；自己退出的不用
  if (userId !== me) await cancelInvite(botId);
  await removeMember(botId, userId);
  await writeAuditLog({ actorUserId: me, action: 'bot.remove_member', entityType: 'bot', entityId: botId, payload: { userId }, request });
  return NextResponse.json({ members: userId === me ? [] : await listMembers(botId) });
}
