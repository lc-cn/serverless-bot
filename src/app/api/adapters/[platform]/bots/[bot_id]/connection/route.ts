import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess, type BotAccessLevel } from '@/lib/auth/permissions';
import { connectDiscord, discordConnection } from '@/lib/bots/discord-connect';
import { connectTelegram, telegramConnection } from '@/lib/bots/telegram-connect';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig } from '@/types';

interface RouteParams {
  params: Promise<{ platform: string; bot_id: string }>;
}

async function gate({ params }: RouteParams, level: BotAccessLevel) {
  const { bot_id: botId } = await params;
  const { error, bot } = await apiRequireBotAccess(botId, level);
  if (error) return { error, bot: null };
  // 其他平台没有查询接口，只能在平台后台填写地址
  if (!['telegram', 'discord'].includes(bot!.platform)) {
    return { error: NextResponse.json({ connection: null }), bot: null };
  }
  if (!(await allowBotAction(bot!.ownerId || 'global'))) {
    return { error: NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 }), bot: null };
  }
  return { error: null, bot: bot! };
}

const stateOf = (bot: BotConfig) => (bot.platform === 'discord' ? discordConnection(bot) : telegramConnection(bot));

/** 查询平台是否在往本站发消息 */
export async function GET(_request: NextRequest, route: RouteParams) {
  const { error, bot } = await gate(route, 'read');
  if (error) return error;
  return NextResponse.json({ connection: await stateOf(bot) });
}

/** 重新接通 */
export async function POST(_request: NextRequest, route: RouteParams) {
  const { error, bot } = await gate(route, 'write');
  if (error) return error;
  if (!bot.enabled) {
    return NextResponse.json({ error: await apiMessage('botDisabled') }, { status: 400 });
  }
  const result = await (bot.platform === 'discord' ? connectDiscord(bot) : connectTelegram(bot));
  return NextResponse.json({
    connection: result.state === 'connected' ? await stateOf(bot) : result,
  });
}
