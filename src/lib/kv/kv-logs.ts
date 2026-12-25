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
  await kv.lpush(key, entry);
  await kv.ltrim(key, 0, max - 1);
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
  const keep = logs.filter((x) => x.timestamp >= before).length;
  if (keep === logs.length) return;
  if (keep === 0) await kv.del(key);
  else await kv.ltrim(key, 0, keep - 1);
}
