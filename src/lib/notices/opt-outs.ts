import type { Bot } from '@/core/bot';
import { isOptedOut } from '@/lib/broadcast/store';
import { startOf } from '@/lib/canvas/graph';
import { listTimedCanvases } from '@/lib/canvas/store';
import { db } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import type { Job, Message, SendResult, SendTarget } from '@/types';
import type { PublicTarget } from './target-rules';
import { targetsOf } from './targets';

/** 收件人回复“退订”以后，群发和自动消息都不再发给他。记在 broadcast_optouts */

const parse = (json: unknown): PublicTarget[] => {
  try {
    return [JSON.parse(String(json))].flat() as PublicTarget[];
  } catch {
    return [];
  }
};

/** 流程里的每一步发给谁 */
export const peopleOfJob = (job: Job | null | undefined): PublicTarget[] => (job?.steps ?? []).flatMap((s) => (s.type === 'send_message' ? targetsOf(s.config) : []));

/** 这个人是不是在收自动消息：最近发给过他，或者他还在收件人里。个人助手的提醒是他自己要的，不算 */
export async function getsAutomatic(botId: string, peerId: string): Promise<boolean> {
  const isHim = (t: { type: string; id: string }) => t.type === 'private' && t.id.trim() === peerId;
  const places: (() => Promise<boolean>)[] = [
    async () => {
      const recent = await db.query<{ target_json: string }>(
        `SELECT DISTINCT t.target_json FROM outgoing o JOIN outgoing_targets t ON t.outgoing_id = o.id
         WHERE o.bot_id = ? AND o.source_kind IN ('schedule', 'notice') AND t.state IN ('sent', 'sending', 'partial', 'unknown', 'failed') AND t.target_json LIKE ?`,
        [botId, `%"${peerId}"%`],
      );
      return recent.some((r) => parse(r.target_json).some(isHim));
    },
    async () => (await db.query<{ targets_json: string }>('SELECT targets_json FROM notices WHERE bot_id = ?', [botId])).some((r) => parse(r.targets_json).some(isHim)),
    async () => {
      const tasks = await db.query<{ job_id: string; owner_id: string }>('SELECT job_id, owner_id FROM scheduled_tasks WHERE bot_id = ?', [botId]);
      const jobs = await Promise.all(tasks.map((t) => storage.getJobForUser(t.job_id, t.owner_id)));
      // 主人改成了流程的也看
      return jobs.some((job) => peopleOfJob(job).some(isHim));
    },
    async () => (await listTimedCanvases()).some((c) => c.botId === botId && isHim(startOf(c.graph).data.to)),
  ];
  for (const look of places) {
    try {
      if (await look()) return true;
    } catch (e) {
      // 还没执行数据库迁移时没有这张表，接着看别的
      console.warn('[notices] cannot tell who gets automatic messages', String(e).slice(0, 120));
    }
  }
  return false;
}

/** 主人自己搭的流程也不发给退订了的人。当成发好了，后面的步骤照常；skipped 让聊天记录不写 */
export const skippingOptedOut = (bot: Bot): Bot =>
  new Proxy(bot, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return async (to: SendTarget, message: Message): Promise<SendResult> =>
          to.type === 'private' && to.userId && (await isOptedOut(target.id, to.userId).catch(() => false)) ? { success: true, skipped: true } : target.sendMessage(to, message);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/** 每一条的收件人里谁退订了，写名字 */
export async function listOptedOut(rows: readonly { id: string; botId: string; targets: readonly PublicTarget[] }[]): Promise<Map<string, string[]>> {
  const people = (targets: readonly PublicTarget[]) => targets.filter((t) => t.type === 'private').map((t) => ({ ...t, id: t.id.trim() }));
  const ids = [...new Set(rows.flatMap((r) => people(r.targets).map((t) => t.id)))];
  if (!ids.length) return new Map();
  const some = (list: readonly string[]) => list.map(() => '?').join(', ');
  const bots = [...new Set(rows.map((r) => r.botId))];
  const found = await db.query<{ bot_id: string; peer_id: string }>(`SELECT bot_id, peer_id FROM broadcast_optouts WHERE bot_id IN (${some(bots)}) AND peer_id IN (${some(ids)})`, [...bots, ...ids]);
  const out = new Set(found.map((r) => `${r.bot_id}\n${r.peer_id}`));
  return new Map(rows.map((r) => [r.id, people(r.targets).filter((t) => out.has(`${r.botId}\n${t.id}`)).map((t) => t.name || t.id).filter((name, i, all) => all.indexOf(name) === i)]));
}
