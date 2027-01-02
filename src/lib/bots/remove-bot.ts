import { getKvRedis } from '@/lib/data-layer';
import { eventLogKey } from '@/lib/kv/kv-logs';
import { syncBotPauses } from '@/lib/billing/bot-pauses';
import { storage } from '@/lib/persistence';
import { detachOrders } from '@/lib/persistence/data';
import { botChatCacheKeys, sandboxChatCacheKey } from '@/lib/persistence/chat-store';
import { SANDBOX_CHAT_BOT_ID } from '@/lib/sandbox/run-chat-pipeline';
import type { BotConfig } from '@/types';
import { deleteAssistant } from '@/lib/assistant/people';
import { clawKeys } from '@/adapters/wechat-claw/state';
import { syncClawPolls } from './claw-poll';
import { failureKey } from './failure-alert';
import { disconnectDiscord } from './discord-connect';
import { discordSessionKey, syncDiscordSockets } from './discord-socket';
import { qqSessionKey, syncQQSockets } from './qq-socket';
import { disconnectTelegram } from './telegram-connect';

const DELETE_BATCH = 500;

async function deleteCache(keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += DELETE_BATCH) await getKvRedis().del(...keys.slice(i, i + DELETE_BATCH));
}

/** 删除机器人和它的聊天记录、运行记录；平台那边也不再往这里发消息 */
export async function removeBot(bot: BotConfig): Promise<void> {
  const keys = [
    ...(await botChatCacheKeys(bot.platform, bot.id, bot.ownerId)),
    eventLogKey(bot.platform, bot.id),
    // 以前“试一试”也写运行记录
    eventLogKey('sandbox', bot.id),
    failureKey(bot.id),
    qqSessionKey(bot.id),
    discordSessionKey(bot.id),
    ...clawKeys(bot.id),
  ];
  // 先清缓存：清理失败时机器人还在，可以再删一次
  await deleteCache(keys);
  if (bot.platform === 'telegram' && bot.enabled) await disconnectTelegram(bot);
  if (bot.platform === 'discord') await disconnectDiscord(bot);
  await deleteAssistant(bot.id);
  await storage.deleteBot(bot.id);
  // 空出一个位置，付费版到期后暂停着的可以恢复一个。没成时定时任务会再做
  if (bot.ownerId) await syncBotPauses(bot.ownerId).catch((e) => console.error('[removeBot] 恢复暂停的机器人失败', e));
  if (bot.platform === 'qq') await syncQQSockets();
  if (bot.platform === 'discord') await syncDiscordSockets();
  if (bot.platform === 'wechat_claw') await syncClawPolls();
  // 清理和删除之间可能又来了消息
  await deleteCache(keys).catch((e) => console.error('[removeBot] 再次清理缓存失败', { botId: bot.id }, e));
}

/** 删除账号和归它所有的全部内容 */
export async function removeAccount(userId: string): Promise<boolean> {
  // 放在最前面：出错时（例如还没升级数据库）什么都还没删
  await detachOrders(userId);
  for (const bot of (await storage.getBots(userId)).filter((b) => b.ownerId === userId)) await removeBot(bot);
  // 运行记录是以前所有人共用的，已经不再写入，也没有页面读取
  await deleteCache([sandboxChatCacheKey(SANDBOX_CHAT_BOT_ID, userId), eventLogKey('sandbox', SANDBOX_CHAT_BOT_ID)]);
  return storage.deleteUser(userId);
}
