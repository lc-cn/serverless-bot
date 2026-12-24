import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

const HOUR_MS = 60 * 60 * 1000;
export const STATS_DAYS = 30;

export type BotCounts = { received: number; replied: number; ai: number; failed: number };
const COLUMNS = ['received', 'replied', 'ai', 'failed'] as const satisfies (keyof BotCounts)[];

/** 累加这一小时的消息数，并记下发消息的人 */
export async function recordBotStats(botId: string, chatterId: string | undefined, counts: BotCounts): Promise<void> {
  const now = Date.now();
  const mysql = getSqlDialect() === 'mysql';
  const upsert = (table: string, key: string, columns: readonly string[], update: string) =>
    `INSERT INTO ${table} (bot_id, ${key}, ${columns.join(', ')}) VALUES (?, ?, ${columns.map(() => '?').join(', ')}) ${
      mysql ? 'ON DUPLICATE KEY UPDATE' : `ON CONFLICT(bot_id, ${key}) DO UPDATE SET`
    } ${update}`;
  const incoming = (c: string) => (mysql ? `VALUES(${c})` : `excluded.${c}`);

  if (COLUMNS.some((c) => counts[c] > 0)) {
    await db.execute(
      upsert('bot_hourly_stats', 'hour', COLUMNS, COLUMNS.map((c) => `${c} = bot_hourly_stats.${c} + ${incoming(c)}`).join(', ')),
      [botId, Math.floor(now / HOUR_MS), ...COLUMNS.map((c) => counts[c])],
    );
  }
  if (chatterId && counts.received > 0) {
    await db.execute(upsert('bot_chatters', 'chatter_id', ['first_at', 'last_at'], `last_at = ${incoming('last_at')}`), [
      botId,
      chatterId,
      now,
      now,
    ]);
  }
}

export type BotStats = {
  /** 每小时一行，at 是这个小时开始的毫秒时间 */
  hours: ({ at: number } & BotCounts)[];
  chatters: { active: number; new: number };
};

export async function getBotStats(botId: string, since: number): Promise<BotStats> {
  const [hours, chatters] = await Promise.all([
    db.query<{ hour: number } & BotCounts>(
      `SELECT hour, ${COLUMNS.join(', ')} FROM bot_hourly_stats WHERE bot_id = ? AND hour >= ? ORDER BY hour`,
      [botId, Math.floor(since / HOUR_MS)],
    ),
    db.queryOne<{ active: number; fresh: number | null }>(
      'SELECT COUNT(*) AS active, SUM(CASE WHEN first_at >= ? THEN 1 ELSE 0 END) AS fresh FROM bot_chatters WHERE bot_id = ? AND last_at >= ?',
      [since, botId, since],
    ),
  ]);
  return {
    hours: hours.map(({ hour, received, replied, ai, failed }) => ({
      at: Number(hour) * HOUR_MS,
      received: Number(received),
      replied: Number(replied),
      ai: Number(ai),
      failed: Number(failed),
    })),
    chatters: { active: Number(chatters?.active ?? 0), new: Number(chatters?.fresh ?? 0) },
  };
}
