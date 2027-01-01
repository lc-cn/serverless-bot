import { after, NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { BotSettingsSchema, getBotSettings, updateBotSettings } from '@/lib/bots/bot-settings';
import { ownerPlace } from '@/lib/bots/owner-place';
import { purgeOldChats } from '@/lib/chat/retention';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const [settings, place] = await Promise.all([getBotSettings(bot!.id), ownerPlace(bot!.id, { notifyTo: null, notifyUrl: '', notifyAuto: true }).catch(() => null)]);
  // auto：什么都不选时会告诉谁，由别的机器人去说的写上是哪个
  return NextResponse.json({ settings, auto: place && { name: place.to.name || place.to.id, ...(place.via.id !== bot!.id && { via: place.via.name }) } });
}

export async function PUT(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = await request.json().catch(() => null);
  const parsed = BotSettingsSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  const result = await updateBotSettings(bot!.id, (old) => {
    // 只改带上的那几项：别的页面刚改过的，不会被这里的旧内容或默认值盖回去
    const sent = Object.fromEntries(Object.entries(parsed.data).filter(([key]) => key in body));
    const keepDays = 'keepDays' in body ? parsed.data.keepDays : old.keepDays;
    // 会删记录，所以只有主人看到的就是现在的保留时间，才按这次的改
    if (keepDays !== old.keepDays && body.keepDaysWas !== old.keepDays) return null;
    // 暂停和恢复走 auto-reply 接口，这张表单里不改
    // 拿来做什么走 uses 接口；网页聊天的欢迎语和窗口走 web-chat 接口，个人账号走 connection 接口
    const elsewhere = bot!.platform === 'web' ? { welcome: old.welcome } : {};
    return { ...old, ...sent, ...elsewhere, webChat: old.webChat, personalAccounts: old.personalAccounts, replyOrder: old.replyOrder, sharedDocs: old.sharedDocs, uses: old.uses, paused: old.paused, keepDays };
  });
  if (!result) return NextResponse.json({ error: await apiMessage('botSettingsChanged') }, { status: 409 });
  const { old, settings } = result;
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
