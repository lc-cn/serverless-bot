import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { startBroadcast } from '@/lib/broadcast/send';
import { cancelPlanned, listBroadcasts, listTargets, resumeBroadcast, stopBroadcast } from '@/lib/broadcast/store';
import { apiMessage } from '@/lib/i18n/api-message';
import { isBotOn, whyOff } from '@/lib/bots/is-bot-on';

export const maxDuration = 300;

const Body = z.object({ action: z.enum(['stop', 'resume']) });

type Route = { params: Promise<{ bot_id: string; id: string }> };

/** 谁收到了、谁没收到 */
export async function GET(_request: NextRequest, { params }: Route) {
  const { bot_id, id } = await params;
  const { error, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  return NextResponse.json({ targets: await listTargets(bot!.id, id) });
}

/** 停止、取消约好的，或接着发剩下的 */
export async function PATCH(request: NextRequest, { params }: Route) {
  const { bot_id, id } = await params;
  const { error, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'action required' }, { status: 400 });
  if (parsed.data.action === 'stop') {
    if (!(await cancelPlanned(bot!.id, id))) await stopBroadcast(bot!.id, id, 'user');
  }
  else if (!isBotOn(bot)) return NextResponse.json({ error: await apiMessage(whyOff(bot)) }, { status: 400 });
  else if (await resumeBroadcast(bot!.id, id)) startBroadcast(id);
  else return NextResponse.json({ error: await apiMessage('broadcast.busy') }, { status: 409 });
  return NextResponse.json({ broadcasts: await listBroadcasts(bot!.id) });
}
