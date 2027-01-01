import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { getCommunity, listCommunities, setLive } from '@/lib/groups/communities';
import { groupsOverview } from '@/lib/groups/overview';
import { listGroupSettings } from '@/lib/groups/settings';
import { apiMessage } from '@/lib/i18n/api-message';

/** communityIds：主人在页面上看到的那几个群。刚加进来的新群不能跟着一起开始 */
const Body = z.object({ communityIds: z.array(z.string().min(1).max(128)).min(1).max(500), live: z.boolean() });

/** 正式开始清理，或者退回试运行 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  const { communityIds, live } = body.data;
  if (communityIds.length === 1 && !(await getCommunity(bot!.id, communityIds[0]))?.active) return NextResponse.json({ error: await apiMessage('groups.missing') }, { status: 404 });
  const { shared, own } = await listGroupSettings(bot!.id);
  const isOn = (id: string) => (own.find((x) => x.communityId === id)?.settings ?? shared).cleanup.enabled;
  for (const c of await listCommunities(bot!.id)) if (communityIds.includes(c.id) && isOn(c.id)) await setLive(bot!.id, c.id, live);
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'groups-live', communityIds, live }, request });
  return NextResponse.json(await groupsOverview(bot!, await getBotSettings(bot!.id)));
}
