import { getBotSettings } from '@/lib/bots/bot-settings';
import { purgeAssistant } from '@/lib/assistant/purge';
import { db, getKvRedis } from '@/lib/data-layer';
import { forgetOldTalk } from '@/lib/customers/profile';
import { purgeGroups } from '@/lib/groups/purge';
import { purgeOutgoing } from '@/lib/notices/outbox';
import { purgeNoticeEvents } from '@/lib/notices/store';
import { trimEventLog } from '@/lib/kv/kv-logs';
import { chatCacheKey, type PeerType } from '@/lib/persistence/chat-store';

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;

/** 删掉一个机器人过期的聊天记录和运行记录。没设保留时间时什么都不删 */
export async function purgeOldChats(bot: { id: string; platform: string }): Promise<number> {
  const { keepDays } = await getBotSettings(bot.id);
  if (!keepDays) return 0;
  const before = Date.now() - keepDays * DAY_MS;
  const cutoff = new Date(before).toISOString();
  const peers = await db.query<{ peer_type: PeerType; peer_id: string }>(
    'SELECT DISTINCT peer_type, peer_id FROM messages WHERE bot_id = ? AND created_at < ?',
    [bot.id, cutoff],
  );
  // 缓存里的那份只在数据库读不到时用，整个删掉就行
  const keys = peers.map((p) => chatCacheKey(bot.platform, bot.id, p.peer_type, p.peer_id));
  for (let i = 0; i < keys.length; i += BATCH) await getKvRedis().del(...keys.slice(i, i + BATCH));
  const { changes } = await db.execute('DELETE FROM messages WHERE bot_id = ? AND created_at < ?', [bot.id, cutoff]);
  // 还没执行数据库迁移时没有这张表
  await forgetOldTalk(bot.id, before).catch((e) => console.warn('[retention] forget summaries failed', e));
  await trimEventLog(bot.platform, bot.id, before);
  return changes;
}

/** 每小时检查一次所有设了保留时间的机器人 */
export async function purgeOldChatsIfDue(): Promise<void> {
  try {
    const hour = Math.floor(Date.now() / 3_600_000);
    if ((await getKvRedis().incr(`chat:purge:${hour}`, 7200)) > 1) return;
    const bots = await db.query<{ id: string; platform: string }>(
      `SELECT b.id, b.platform FROM bot_settings s JOIN bots b ON b.id = s.bot_id
       WHERE s.settings_json LIKE '%"keepDays":%' AND s.settings_json NOT LIKE '%"keepDays":0%'`,
    );
    for (const bot of bots) {
      await purgeOldChats(bot).catch((e) => console.error('[retention] failed', { botId: bot.id }, e));
    }
    await purgeGroups();
    // 还没执行数据库迁移时没有这张表
    await purgeOutgoing().catch((e) => console.warn('[retention] outgoing failed', e));
    await purgeAssistant().catch((e) => console.warn('[retention] assistant failed', e));
    await purgeNoticeEvents().catch((e) => console.warn('[retention] notice events failed', e));
  } catch (e) {
    console.error('[retention] failed', e);
  }
}
