import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adapterRegistry } from '@/core';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { hasCard } from '@/lib/groups/cards';
import { getCommunity } from '@/lib/groups/communities';
import { getGroupSettings } from '@/lib/groups/settings';
import { tryGreeting } from '@/lib/groups/welcome';
import { WelcomeFields } from '@/lib/groups/welcome-settings';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import '@/adapters';

const Body = z.object({ communityId: z.string().min(1).max(128), text: WelcomeFields.shape.text.min(1) });

/** 照正在写的欢迎语发一条到群里看看 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const fail = async (key: string, status: number, values?: Record<string, string>) => NextResponse.json({ error: await apiMessage(key, values) }, { status });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success || !hasCard(bot!.platform, 'welcome')) return fail('groups.invalid', 400);
  const { communityId, text } = body.data;
  if (!(await getCommunity(bot!.id, communityId))?.active) return fail('groups.missing', 404);
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return fail('tooManyRequests', 429);
  const sent = await tryGreeting(adapterRegistry.get(bot!.platform)!.getOrCreateBot(bot!), communityId, text, await getGroupSettings(bot!.id, communityId)).catch((e) => ({ success: false, error: String(e) }));
  if (sent === 'no_channel') return fail('groups.noSystemChannel', 400);
  if (!sent.success) return fail('groups.sendFailed', 400, { reason: (sent.error || '?').slice(0, 200) });
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'groups', card: 'welcome', communityId, tried: true }, request });
  return NextResponse.json({ ok: true });
}
