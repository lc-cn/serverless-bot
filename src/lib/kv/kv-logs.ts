import { getKvRedis } from '@/lib/data-layer';

export interface EventLogEntry {
  id: string; // event id
  type: string;
  subType?: string;
  platform: string;
  botId: string;
  timestamp: number;
  sender?: { userId?: string; name?: string };
  groupId?: string;
  summary?: Record<string, unknown>;
}

export const eventLogKey = (platform: string, botId: string) => `logs:events:${platform}:${botId}`;

export async function appendEventLog(platform: string, botId: string, entry: EventLogEntry, max = 200) {
  const kv = getKvRedis();
  const key = eventLogKey(platform, botId);
  // 同时发出的命令合在一次请求里，先后不变
  await Promise.all([kv.lpush(key, entry), kv.ltrim(key, 0, max - 1)]);
}

export async function getEventLogs(platform: string, botId: string, limit = 50): Promise<EventLogEntry[]> {
  const kv = getKvRedis();
  const key = eventLogKey(platform, botId);
  const logs = (await kv.lrange<EventLogEntry>(key, 0, limit - 1)) || [];
  return logs;
}

/** 只留这个时间之后的。新的在前面，所以从后面截掉 */
export async function trimEventLog(platform: string, botId: string, before: number): Promise<void> {
  const kv = getKvRedis();
  const key = eventLogKey(platform, botId);
  const logs = (await kv.lrange<EventLogEntry>(key, 0, -1)) || [];
  const expired = logs.filter((x) => x.timestamp < before).length;
  // 按过期的条数从后面截，这时刚写进来的新记录不受影响
  if (expired > 0) await kv.ltrim(key, 0, -(expired + 1));
}

/** 改写最近的记录，返回 null 的去掉：群里的人要求删除、机器人离开了群、群换了编号 */
export async function rewriteEventLogs(platform: string, botId: string, change: (entry: EventLogEntry) => EventLogEntry | null): Promise<void> {
  const kv = getKvRedis();
  const key = eventLogKey(platform, botId);
  const logs = (await kv.lrange<EventLogEntry>(key, 0, -1)) || [];
  const next = logs.map(change);
  if (next.every((x, i) => x === logs[i])) return;
  // 新的在前面：只去掉后面读到的这几条，这时刚写进来的不受影响
  await kv.ltrim(key, 0, -(logs.length + 1));
  const kept = next.filter((x) => x !== null);
  if (kept.length) await kv.rpush(key, ...kept);
}

export const dropEventLogs = (platform: string, botId: string, drop: (entry: EventLogEntry) => boolean) => rewriteEventLogs(platform, botId, (x) => (drop(x) ? null : x));
