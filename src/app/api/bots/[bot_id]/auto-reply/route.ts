import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { setBotPaused } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';

const Body = z.object({ on: z.boolean() });

/** 暂停或恢复自动回复。暂停时仍然接着平台，消息照样收下 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  await setBotPaused(bot!.id, !parsed.data.on);
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'auto-reply', on: parsed.data.on },
    request,
  });
  return NextResponse.json({ on: parsed.data.on });
}
