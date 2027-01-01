import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess, type BotAccessLevel } from '@/lib/auth/permissions';
import { allowAccount } from '@/adapters/telegram/personal-accounts';
import { writeAuditLog } from '@/lib/audit';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { connectDiscord, discordConnection } from '@/lib/bots/discord-connect';
import { setLive } from '@/lib/bots/discord-socket';
import { isWebhookSeen, markWebhookSeen } from '@/lib/bots/webhook-seen';
import { connectTelegram, telegramConnection } from '@/lib/bots/telegram-connect';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';

interface RouteParams {
  params: Promise<{ platform: string; bot_id: string }>;
}

async function gate({ params }: RouteParams, level: BotAccessLevel) {
  const { bot_id: botId } = await params;
  const { error, bot, session } = await apiRequireBotAccess(botId, level);
  if (error) return { error, bot: null, session: null };
  // 其他平台没有查询接口，只能在平台后台填写地址
  if (!['telegram', 'discord'].includes(bot!.platform)) {
    return { error: NextResponse.json({ connection: null }), bot: null, session: null };
  }
  if (!(await allowBotAction(bot!.ownerId || 'global'))) {
    return { error: NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 }), bot: null, session: null };
  }
  return { error: null, bot: bot!, session: session! };
}

const stateOf = (bot: BotConfig) => (bot.platform === 'discord' ? discordConnection(bot) : telegramConnection(bot));

/** 查询平台是否在往本站发消息 */
export async function GET(_request: NextRequest, route: RouteParams) {
  const { error, bot } = await gate(route, 'read');
  if (error) return error;
  const connection = await stateOf(bot);
  // 平台说已经接通了，列表里就不用再催他去填地址
  if (connection.state === 'connected' && !(await isWebhookSeen(bot.id))) await markWebhookSeen(bot.id);
  return NextResponse.json({ connection });
}

/** 重新接通 */
export async function POST(_request: NextRequest, route: RouteParams) {
  const { error, bot, session } = await gate(route, 'write');
  if (error) return error;
  if (!bot.enabled) {
    return NextResponse.json({ error: await apiMessage('botDisabled') }, { status: 400 });
  }
  const result = await (bot.platform === 'discord' ? connectDiscord(bot) : connectTelegram(bot));
  trackOneTrackServerEvent({
    event: 'bot_lifecycle',
    userId: session.user.id,
    properties: {
      platform_adapter: bot.platform,
      action: 'reconnect',
      enabled: Boolean(bot.enabled),
    },
  });
  return NextResponse.json({
    connection: result.state === 'connected' ? await stateOf(bot) : result,
  });
}

/** Telegram：允许或停用某个人的个人账号；Discord：收不收频道里的普通消息 */
export async function PATCH(request: NextRequest, route: RouteParams) {
  const { error, bot, session } = await gate(route, 'write');
  if (error) return error;
  const body = await request.json().catch(() => null);
  if (bot.platform === 'discord') {
    if (typeof body?.live !== 'boolean') return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
    const result = await setLive(bot, body.live);
    if ('invalid' in result) return NextResponse.json({ error: await apiMessage(result.invalid) }, { status: 400 });
    await writeAuditLog({ actorUserId: session.user.id, action: 'bot.update', entityType: 'bot', entityId: bot.id, payload: { source: 'live', live: body.live }, request });
    trackOneTrackServerEvent({
      event: 'bot_lifecycle',
      userId: session.user.id,
      properties: {
        platform_adapter: bot.platform,
        action: 'toggle_live',
        enabled: Boolean(result.bot.enabled),
      },
    });
    return NextResponse.json({ connection: await discordConnection(result.bot) });
  }
  if (bot.platform !== 'telegram' || typeof body?.account !== 'string' || typeof body.allowed !== 'boolean' || !(await allowAccount(bot.id, body.account, body.allowed))) {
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
