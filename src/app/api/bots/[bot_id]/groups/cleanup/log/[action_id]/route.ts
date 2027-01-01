import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { recheckAccess } from '@/lib/groups/access';
import { getAction, noteRemoved } from '@/lib/groups/actions';
import { undo } from '@/lib/groups/cleanup-log';
import { toSite } from '@/lib/groups/text';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import '@/adapters';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('undo'), trust: z.boolean().default(false), /** 顺手放行的网站 */ site: z.string().max(253).refine((x) => toSite(x) === x).optional(), /** 顺手去掉的违禁词 */ word: z.string().min(1).max(50).optional(), /** 只在这个群改 */ here: z.boolean().default(false) }),
  z.object({ do: z.literal('remove') }),
]);

/** 弄错了，或者把这个人移出群 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string; action_id: string }> }) {
  const { bot_id, action_id } = await params;
  const { error, session, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  const action = await getAction(bot!.id, action_id);
  if (!action) return NextResponse.json({ error: await apiMessage('groups.noAction') }, { status: 404 });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const live = adapterRegistry.get(bot!.platform)!.getOrCreateBot(bot!);
  // 操作记录里不写是谁，他可能会要求删掉自己的数据
  const audit = () => writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: `groups-${body.data.do}`, communityId: action.communityId, actionId: action.id }, request });
  if (body.data.do === 'undo') {
    const done = await undo(live, action.id, body.data);
    await audit();
    return NextResponse.json({ unmuted: done?.unmute ? done.unmute.ok : null });
  }
  const removed = await live.tryRemove(action.communityId, action.userId);
  await audit();
  if (removed.ok) await noteRemoved(bot!.id, action);
  if (removed.ok) return NextResponse.json({ ok: true });
  if (removed.reason === 'no_permission') after(() => recheckAccess(live, action.communityId, 'remove').catch(() => undefined));
  const why = ['no_permission', 'is_admin', 'gone'].includes(removed.reason) ? removed.reason : 'failed';
  return NextResponse.json({ error: await apiMessage(`groups.remove.${why}`) }, { status: 409 });
}
