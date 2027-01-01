import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { recheckAccess } from '@/lib/groups/access';
import { getCommunity, listCommunities } from '@/lib/groups/communities';
import { groupsOverview } from '@/lib/groups/overview';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import '@/adapters';

const Body = z.object({ communityId: z.string().min(1).max(128).optional() });
/** 一次最多查这么多个群，同时查几个；群很多时先查最久没查的 */
const MAX = 30;
const AT_ONCE = 5;

/** 重新检查机器人在一个群里的权限；不写是哪个群时都查 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  const { communityId } = body.data;
  if (communityId && !(await getCommunity(bot!.id, communityId))) return NextResponse.json({ error: await apiMessage('groups.missing') }, { status: 404 });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const live = adapterRegistry.get(bot!.platform)!.getOrCreateBot(bot!);
  const ids = communityId ? [communityId] : (await listCommunities(bot!.id)).sort((a, b) => (a.accessAt ?? 0) - (b.accessAt ?? 0)).slice(0, MAX).map((c) => c.id);
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => recheckAccess(live, id).catch((e) => console.warn('[groups] check access failed', { botId: bot!.id }, String(e).slice(0, 200)))));
  }
  return NextResponse.json(await groupsOverview(bot!, await getBotSettings(bot!.id)));
}
