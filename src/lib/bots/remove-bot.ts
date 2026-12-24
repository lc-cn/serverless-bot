import { deleteEventLogs } from '@/lib/kv/kv-logs';
import { storage } from '@/lib/persistence';
import { deleteBotChatCache } from '@/lib/persistence/chat-store';
import type { BotConfig } from '@/types';
import { clearLastFailure } from './failure-alert';
import { disconnectTelegram } from './telegram-connect';

/** 删除机器人和它的聊天记录、运行记录；平台那边也不再往这里发消息 */
export async function removeBot(bot: BotConfig): Promise<void> {
  if (bot.platform === 'telegram' && bot.enabled) await disconnectTelegram(bot);
  try {
    await Promise.all([
      deleteBotChatCache(bot.platform, bot.id, bot.ownerId),
      deleteEventLogs(bot.platform, bot.id),
      deleteEventLogs('sandbox', bot.id),
      clearLastFailure(bot.id),
    ]);
  } catch (e) {
    console.error('[removeBot] 清理缓存失败', { botId: bot.id }, e);
  }
  await storage.deleteBot(bot.id);
}

/** 删除账号和归它所有的全部内容 */
export async function removeAccount(userId: string): Promise<boolean> {
  for (const bot of (await storage.getBots(userId)).filter((b) => b.ownerId === userId)) await removeBot(bot);
  return storage.deleteUser(userId);
}
