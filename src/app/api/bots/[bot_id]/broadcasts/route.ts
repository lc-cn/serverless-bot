import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { canBroadcast } from '@/lib/bots/platform-abilities';
import { MAX_AUDIENCE, MAX_BROADCAST_TEXT, MAX_DAYS_AHEAD, MAX_PER_DAY, MAX_PLANNED } from '@/lib/broadcast/rules';
import { startBroadcast } from '@/lib/broadcast/send';
import { createBroadcast, listAudience, listBroadcasts } from '@/lib/broadcast/store';
import { apiMessage } from '@/lib/i18n/api-message';
import { isBotOn, whyOff } from '@/lib/bots/is-bot-on';

export const maxDuration = 300;

type Route = { params: Promise<{ bot_id: string }> };

const Body = z.object({
  id: z.string().regex(/^[\w-]{8,64}$/),
  text: z.string().trim().min(1).max(MAX_BROADCAST_TEXT),
  to: z
    .array(z.object({ type: z.enum(['contact', 'group']), id: z.string().min(1).max(200) }))
    .min(1)
    .max(MAX_AUDIENCE * 2),
  /** 到这个时间再发；不写就现在发 */
  send_at: z.number().int().positive().optional(),
});

/** 最近的群发和进度；带 audience=1 时还有能发给谁 */
export async function GET(request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const [broadcasts, audience] = await Promise.all([
    listBroadcasts(bot!.id),
    request.nextUrl.searchParams.has('audience') ? listAudience(bot!) : null,
  ]);
  return NextResponse.json({ broadcasts, ...audience });
}

export async function POST(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const refuse = async (key: string, status = 400) =>
    NextResponse.json({ error: await apiMessage(key, { max: MAX_PER_DAY, days: MAX_DAYS_AHEAD, planned: MAX_PLANNED }) }, { status });
  if (!canBroadcast(bot!.platform)) return refuse('broadcast.unsupported');
  if (!isBotOn(bot)) return refuse(whyOff(bot));
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse('broadcast.invalid');
  const { id, text, to, send_at: sendAt } = parsed.data;
  if (sendAt && sendAt <= Date.now()) return refuse('schedule.past');
  if (sendAt && sendAt > Date.now() + MAX_DAYS_AHEAD * 86_400_000) return refuse('broadcast.tooFar');

  // 只发给页面上确认过的人，并且现在仍然能发
  const wanted = new Set(to.map((x) => `${x.type}:${x.id}`));
  const peers = (await listAudience(bot!)).peers.filter((x) => wanted.has(`${x.type}:${x.id}`));
  if (!peers.length) return refuse('broadcast.nobody');

  const result = await createBroadcast(bot!.id, { id, text, peers, sendAt });
  if (result === 'busy') return refuse('broadcast.busy', 409);
  if (result === 'tooMany') return refuse('broadcast.tooMany', 429);
  if (result === 'tooManyPlanned') return refuse('broadcast.tooManyPlanned', 429);
  if (result === 'created') {
    if (!sendAt) startBroadcast(id);
    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'bot.broadcast',
      entityType: 'bot',
      entityId: bot!.id,
      payload: { broadcastId: id, total: peers.length, sendAt },
      request,
    });
  }
  return NextResponse.json({ broadcasts: await listBroadcasts(bot!.id) });
}
