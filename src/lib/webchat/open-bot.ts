import { getBotSettings, type BotSettings } from '@/lib/bots/bot-settings';
import { storage } from '@/lib/persistence';
import type { BotConfig } from '@/types';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 能打开的网页聊天。没有这个机器人、不是网页聊天，或者停用了，都返回 null */
export async function openWebBot(botId: string): Promise<BotConfig | null> {
  const bot = await storage.getBot(botId);
  return bot?.platform === 'web' && isBotOn(bot) ? bot : null;
}

/** 给访客看的内容；主人的其他设置不能带出去 */
export const publicLook = (bot: BotConfig, { webChat, welcome }: BotSettings) => ({ ...webChat, title: webChat.title || bot.name, welcome });
export type PublicLook = ReturnType<typeof publicLook>;

export async function loadWebChat(botId: string): Promise<PublicLook | null> {
  const bot = await openWebBot(botId);
  return bot && publicLook(bot, await getBotSettings(bot.id));
}
