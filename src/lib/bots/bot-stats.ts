import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

/** 半小时一格：有的时区和 UTC 差半小时，按小时存会把一天的边界算错 */
const SLOT_MS = 30 * 60 * 1000;
export const STATS_DAYS = 30;

export type BotCounts = { received: number; replied: number; ai: number; failed: number };
const COLUMNS = ['received', 'replied', 'ai', 'failed'] as const satisfies (keyof BotCounts)[];

const upsert = (table: string, key: string, columns: readonly string[], update: (incoming: (c: string) => string) => string) => {
  const mysql = getSqlDialect() === 'mysql';
  return `INSERT INTO ${table} (bot_id, ${key}, ${columns.join(', ')}) VALUES (?, ?, ${columns.map(() => '?').join(', ')}) ${
    mysql ? 'ON DUPLICATE KEY UPDATE' : `ON CONFLICT(bot_id, ${key}) DO UPDATE SET`
  } ${update((c) => (mysql ? `VALUES(${c})` : `excluded.${c}`))}`;
};
const addToSlot = (table: string, columns: readonly string[], botId: string, now: number, counts: number[]): [string, (string | number)[]] => [
  upsert(table, 'slot', columns, (incoming) => columns.map((c) => `${c} = ${table}.${c} + ${incoming(c)}`).join(', ')),
  [botId, Math.floor(now / SLOT_MS), ...counts],
];

/** 累加这半小时的消息数，并记下发消息的人 */
export async function recordBotStats(botId: string, chatterId: string | undefined, counts: BotCounts): Promise<void> {
  const now = Date.now();
  await Promise.all([
    COLUMNS.some((c) => counts[c] > 0) && db.execute(...addToSlot('bot_message_stats', COLUMNS, botId, now, COLUMNS.map((c) => counts[c]))),
    chatterId && counts.received > 0 &&
      db.execute(upsert('bot_chatters', 'chatter_id', ['first_at', 'last_at'], (incoming) => `last_at = ${incoming('last_at')}`), [botId, chatterId, now, now]),
  ]);
}

/** needed：要主人来回的消息；handed：其中机器人已经先回了一句的；filled：问齐了资料的 */
export type BotOutcomes = { needed: number; handed: number; filled: number };
const OUTCOMES = ['needed', 'handed', 'filled'] as const satisfies (keyof BotOutcomes)[];

export async function recordOutcome(botId: string, counts: BotOutcomes): Promise<void> {
  if (!OUTCOMES.some((c) => counts[c] > 0)) return;
  await db.execute(...addToSlot('bot_outcomes', OUTCOMES, botId, Date.now(), OUTCOMES.map((c) => counts[c])));
}

export type StatsSlot = { at: number } & BotCounts & BotOutcomes;
export type BotStats = {
  /** 半小时一行，at 是这半小时开始的毫秒时间 */
  slots: StatsSlot[];
  chatters: { active: number; new: number };
};

export async function getBotStats(botId: string, since: number, until = Number.MAX_SAFE_INTEGER): Promise<BotStats> {
  const [slots, outcomes, chatters] = await Promise.all([
    db.query<{ slot: number } & BotCounts>(
      `SELECT slot, ${COLUMNS.join(', ')} FROM bot_message_stats WHERE bot_id = ? AND slot >= ? AND slot < ? ORDER BY slot`,
      [botId, Math.floor(since / SLOT_MS), Math.floor(until / SLOT_MS)],
    ),
    // 还没执行数据库迁移时没有这张表
    db
      .query<{ slot: number } & BotOutcomes>(`SELECT slot, ${OUTCOMES.join(', ')} FROM bot_outcomes WHERE bot_id = ? AND slot >= ? AND slot < ?`, [
        botId,
        Math.floor(since / SLOT_MS),
        Math.floor(until / SLOT_MS),
      ])
      .catch(() => []),
    db.queryOne<{ active: number; fresh: number | null }>(
      'SELECT COUNT(*) AS active, SUM(CASE WHEN first_at >= ? THEN 1 ELSE 0 END) AS fresh FROM bot_chatters WHERE bot_id = ? AND last_at >= ? AND first_at < ?',
      [since, botId, since, until],
    ),
  ]);
  const outcomeOf = new Map(outcomes.map((x) => [Number(x.slot), x]));
  return {
    slots: slots.map(({ slot, received, replied, ai, failed }) => ({
      at: Number(slot) * SLOT_MS,
      received: Number(received),
      replied: Number(replied),
      ai: Number(ai),
      failed: Number(failed),
      needed: Number(outcomeOf.get(Number(slot))?.needed ?? 0),
      handed: Number(outcomeOf.get(Number(slot))?.handed ?? 0),
      filled: Number(outcomeOf.get(Number(slot))?.filled ?? 0),
    })),
    chatters: { active: Number(chatters?.active ?? 0), new: Number(chatters?.fresh ?? 0) },
  };
}
