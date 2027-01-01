import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { BotSettingsSchema, updateBotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';

const Body = BotSettingsSchema.pick({ notifyTo: true, notifyUrl: true });

/** 主人说收到了测试消息，才存下来。和设置里的“有事通知我”是同一个地方 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || (!parsed.data.notifyTo && !parsed.data.notifyUrl)) return NextResponse.json({ error: await apiMessage('notify.badAddress') }, { status: 400 });
  const { notifyTo, notifyUrl } = parsed.data;
  await updateBotSettings(bot!.id, (old) => ({ ...old, notifyTo, notifyUrl }));
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'groups-notify' }, request });
  return NextResponse.json({ notify: { notifyTo, notifyUrl } });
}
