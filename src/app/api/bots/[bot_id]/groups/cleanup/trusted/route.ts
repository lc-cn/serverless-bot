import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { getCommunity } from '@/lib/groups/communities';
import { listTrusted, setTrusted } from '@/lib/groups/members';
import { apiMessage } from '@/lib/i18n/api-message';

type Params = { params: Promise<{ bot_id: string }> };
const read = async (botId: string, communityId: string) => NextResponse.json({ trusted: (await listTrusted(botId, communityId)).map(({ userId, name }) => ({ userId, name })) });

/** 一个群里信任的人，不检查他们 */
export async function GET(request: NextRequest, { params }: Params) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return read(bot!.id, (request.nextUrl.searchParams.get('community') ?? '').slice(0, 128));
}

const Body = z.object({ communityId: z.string().min(1).max(128), userId: z.string().min(1).max(200), name: z.string().max(200).optional(), on: z.boolean() });

export async function PUT(request: NextRequest, { params }: Params) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  const { communityId, userId, name, on } = body.data;
  if (!(await getCommunity(bot!.id, communityId))) return NextResponse.json({ error: await apiMessage('groups.missing') }, { status: 404 });
  await setTrusted({ botId: bot!.id, communityId, userId, name }, on);
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'groups-trusted', communityId, on }, request });
  return read(bot!.id, communityId);
}
