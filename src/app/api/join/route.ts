import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { addMember, findInvite } from '@/lib/bots/members';
import { apiMessage } from '@/lib/i18n/api-message';
import { storage } from '@/lib/persistence';

/** 点了邀请链接里的“加入” */
export async function POST(request: NextRequest) {
  const { error, session } = await apiRequireAuth();
  if (error) return error;
  const body = await request.json().catch(() => null);
  const botId = await findInvite(String(body?.token ?? ''));
  const bot = botId ? await storage.getBot(botId) : null;
  if (!bot) return NextResponse.json({ error: await apiMessage('members.expired') }, { status: 404 });
  const { id } = session!.user;
  if (bot.ownerId !== id) {
    if (!(await addMember(bot.id, id))) return NextResponse.json({ error: await apiMessage('members.full') }, { status: 403 });
    await writeAuditLog({ actorUserId: id, action: 'bot.join', entityType: 'bot', entityId: bot.id, payload: {}, request });
  }
  return NextResponse.json({ url: `/adapter/${bot.platform}/${bot.id}` });
}
