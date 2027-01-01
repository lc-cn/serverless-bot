import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { BOT_USES, updateBotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';

const Body = z.object({ uses: z.array(z.enum(BOT_USES)).max(BOT_USES.length) });

/** 机器人拿来做什么 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  const uses = BOT_USES.filter((x) => parsed.data.uses.includes(x));
  await updateBotSettings(bot!.id, (old) => ({ ...old, uses }));
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'uses', uses }, request });
  return NextResponse.json({ uses });
}
