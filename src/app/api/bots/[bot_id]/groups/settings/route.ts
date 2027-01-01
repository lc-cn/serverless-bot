import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { ownerPlace } from '@/lib/bots/owner-place';
import { receiveEverything } from '@/lib/bots/telegram-connect';
import { listBotCanvases } from '@/lib/canvas/store';
import { CARD_FIELDS, CARDS, hasCard } from '@/lib/groups/cards';
import { getCommunity, startTrials } from '@/lib/groups/communities';
import { ownFlows } from '@/lib/groups/own-flows';
import { groupsOverview } from '@/lib/groups/overview';
import { getGroupSettings, saveGroupSettings, SHARED } from '@/lib/groups/settings';
import { apiMessage } from '@/lib/i18n/api-message';

/** patch 为 null：这个群用回共用的设置 */
const Body = z.object({ communityId: z.string().max(128).default(SHARED), card: z.enum(CARDS), patch: z.record(z.string(), z.unknown()).nullable() });

/** 改一张卡片的几项，communityId 为空是所有群共用的那一套 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const fail = async (key: string, status: number, values?: Record<string, string>) => NextResponse.json({ error: await apiMessage(key, values) }, { status });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return fail('groups.invalid', 400);
  const { communityId, card } = body.data;
  // 写错的项要说出来，不能悄悄丢掉
  const patch = body.data.patch && CARD_FIELDS[card].partial().strict().safeParse(body.data.patch);
  if (patch?.success === false || (!patch && communityId === SHARED) || !hasCard(bot!.platform, card)) return fail('groups.invalid', 400);
  if (communityId !== SHARED && !(await getCommunity(bot!.id, communityId))?.active) return fail('groups.missing', 404);

  const turnsOn = patch ? patch.data.enabled === true : (await getGroupSettings(bot!.id))[card].enabled;
  const wasOn = turnsOn && (await getGroupSettings(bot!.id, communityId))[card].enabled;
  if (turnsOn) {
    const settings = await getBotSettings(bot!.id);
    if (!settings.notifyUrl && !(await ownerPlace(bot!.id, settings))) return fail('groups.needsNotify', 409);
    const [own] = card === 'cleanup' ? ownFlows(await listBotCanvases(bot!.id), card) : [];
    if (own) return fail('groups.ownFlow', 409, { name: own.name });
  }
  await saveGroupSettings(bot!.id, communityId, card, patch && patch.data);
  if (turnsOn && !wasOn && card === 'cleanup') await startTrials(bot!.id, communityId || undefined);
  // 以前接入的，平台还没把改过的消息、入群申请这些发过来
  if (turnsOn && bot!.platform === 'telegram') after(() => receiveEverything(bot!).catch((e) => console.warn('[groups] subscribe failed', { botId: bot!.id }, String(e).slice(0, 200))));
  // 违禁词这些内容不写进操作记录
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'groups', card, communityId, changed: patch ? Object.keys(patch.data) : null, ...(patch?.data.enabled === undefined ? {} : { enabled: patch.data.enabled }) },
    request,
  });
  return NextResponse.json(await groupsOverview(bot!, await getBotSettings(bot!.id)));
}
