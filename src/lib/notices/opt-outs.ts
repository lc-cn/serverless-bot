import { readMessageJob } from '@/lib/bots/scheduled-message';
import { db } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import type { PublicTarget } from './target-rules';

/** 收件人回复“退订”以后，群发和自动消息都不再发给他。记在 broadcast_optouts */

const parse = (json: unknown): PublicTarget[] => {
  try {
    return [JSON.parse(String(json))].flat() as PublicTarget[];
  } catch {
    return [];
  }
};

/** 这个人是不是在收自动消息：最近发给过他，或者他还在收件人里。个人助手的提醒是他自己要的，不算 */
export async function getsAutomatic(botId: string, peerId: string): Promise<boolean> {
  const isHim = (t: PublicTarget) => t.type === 'private' && t.id === peerId;
  try {
    const recent = await db.query<{ target_json: string }>(
      `SELECT DISTINCT t.target_json FROM outgoing o JOIN outgoing_targets t ON t.outgoing_id = o.id
       WHERE o.bot_id = ? AND o.source_kind IN ('schedule', 'notice') AND t.state IN ('sent', 'sending', 'partial', 'unknown', 'failed') AND t.target_json LIKE ?`,
      [botId, `%"${peerId}"%`],
    );
    if (recent.some((r) => parse(r.target_json).some(isHim))) return true;
    const notices = await db.query<{ targets_json: string }>('SELECT targets_json FROM notices WHERE bot_id = ?', [botId]);
    if (notices.some((r) => parse(r.targets_json).some(isHim))) return true;
    const tasks = await db.query<{ job_id: string; owner_id: string }>('SELECT job_id, owner_id FROM scheduled_tasks WHERE bot_id = ?', [botId]);
    const jobs = await Promise.all(tasks.map((t) => storage.getJobForUser(t.job_id, t.owner_id)));
    return jobs.some((job) => readMessageJob(job)?.targets.some(isHim));
  } catch (e) {
    // 还没执行数据库迁移时没有这些表
    console.warn('[notices] cannot tell who gets automatic messages', String(e).slice(0, 120));
    return false;
  }
}

/** 每一条的收件人里谁退订了，写名字 */
export async function listOptedOut(rows: readonly { id: string; botId: string; targets: readonly PublicTarget[] }[]): Promise<Map<string, string[]>> {
  const people = (targets: readonly PublicTarget[]) => targets.filter((t) => t.type === 'private');
  const ids = [...new Set(rows.flatMap((r) => people(r.targets).map((t) => t.id)))];
  if (!ids.length) return new Map();
  const some = (list: readonly string[]) => list.map(() => '?').join(', ');
  const bots = [...new Set(rows.map((r) => r.botId))];
  const found = await db.query<{ bot_id: string; peer_id: string }>(`SELECT bot_id, peer_id FROM broadcast_optouts WHERE bot_id IN (${some(bots)}) AND peer_id IN (${some(ids)})`, [...bots, ...ids]);
  const out = new Set(found.map((r) => `${r.bot_id}\n${r.peer_id}`));
  return new Map(rows.map((r) => [r.id, people(r.targets).filter((t) => out.has(`${r.botId}\n${t.id}`)).map((t) => t.name || t.id)]));
}
