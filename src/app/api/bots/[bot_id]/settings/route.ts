import { after, NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { BotSettingsSchema, getBotSettings, saveBotSettings } from '@/lib/bots/bot-settings';
import { purgeOldChats } from '@/lib/chat/retention';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  return NextResponse.json({ settings: await getBotSettings(bot!.id) });
}

export async function PUT(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = await request.json().catch(() => null);
  const parsed = BotSettingsSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  // 暂停和恢复走 auto-reply 接口，这张表单里不改
  const old = await getBotSettings(bot!.id);
  // 没带保留时间就是没改，不能用默认值盖掉
  const settings = { ...parsed.data, paused: old.paused, keepDays: 'keepDays' in body ? parsed.data.keepDays : old.keepDays };
  await saveBotSettings(bot!.id, settings);
  if (settings.keepDays && settings.keepDays !== old.keepDays) {
    after(() => purgeOldChats(bot!).catch((e) => console.error('[retention] failed', { botId: bot!.id }, e)));
  }
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot!.id,
    payload: { source: 'bot-settings' },
    request,
  });
  return NextResponse.json({ settings });
}
