import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess, type BotAccessLevel } from '@/lib/auth/permissions';
import { allowAccount } from '@/adapters/telegram/personal-accounts';
import { writeAuditLog } from '@/lib/audit';
import { connectTelegram, telegramConnection } from '@/lib/bots/telegram-connect';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

interface RouteParams {
  params: Promise<{ platform: string; bot_id: string }>;
}

async function gate({ params }: RouteParams, level: BotAccessLevel) {
  const { bot_id: botId } = await params;
  const { error, bot, session } = await apiRequireBotAccess(botId, level);
  if (error) return { error, bot: null, session: null };
  // 其他平台没有查询接口，只能在平台后台填写地址
  if (bot!.platform !== 'telegram') {
    return { error: NextResponse.json({ connection: null }), bot: null, session: null };
  }
  if (!(await allowBotAction(bot!.ownerId || 'global'))) {
    return { error: NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 }), bot: null, session: null };
  }
  return { error: null, bot: bot!, session: session! };
}

/** 查询 Telegram 是否在往本站发消息 */
export async function GET(_request: NextRequest, route: RouteParams) {
  const { error, bot } = await gate(route, 'read');
  if (error) return error;
  return NextResponse.json({ connection: await telegramConnection(bot) });
}

/** 重新接通 */
export async function POST(_request: NextRequest, route: RouteParams) {
  const { error, bot } = await gate(route, 'write');
  if (error) return error;
  if (!bot.enabled) {
    return NextResponse.json({ error: await apiMessage('botDisabled') }, { status: 400 });
  }
  const result = await connectTelegram(bot);
  return NextResponse.json({
    connection: result.state === 'connected' ? await telegramConnection(bot) : result,
  });
}

/** 允许或停用某个人的个人账号 */
export async function PATCH(request: NextRequest, route: RouteParams) {
  const { error, bot, session } = await gate(route, 'write');
  if (error) return error;
  const body = await request.json().catch(() => null);
  if (typeof body?.account !== 'string' || typeof body.allowed !== 'boolean' || !(await allowAccount(bot.id, body.account, body.allowed))) {
    return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  }
  await writeAuditLog({
    actorUserId: session.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot.id,
    payload: { source: 'personal-account', account: body.account, allowed: body.allowed },
    request,
  });
  return NextResponse.json({ connection: await telegramConnection(bot) });
}
