import { withoutCheck } from '@/lib/groups/outgoing';
import { after } from 'next/server';
import { adapterRegistry, type Bot } from '@/core';
import { fillName, hasName } from '@/lib/bots/fill-name';
import { platformName } from '@/lib/chat/peer-name';
import { recordBotMessage } from '@/lib/chat/record-history';
import { db } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import type { PeerType } from '@/lib/persistence/chat-store';
import type { Message } from '@/types';
import { gapOf, withOptOut } from './rules';
import { isOptedOut, LEASE_MS, startPlanned, stopBroadcast, type TargetState } from './store';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 一次最多发这么久，剩下的由每分钟一次的检查接着发。小于接口的 maxDuration */
const BUDGET_MS = 230_000;
const RENEW_MS = 30_000;
/** 平台一直说发得太快，过了这么久就停下 */
const GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** 连着这么多个都出错，多半是机器人本身有问题，停下来让主人看 */
const MAX_ERRORS_IN_ROW = 5;
/** 发几条看一次机器人还开着没有 */
const CHECK_EVERY = 20;

const LIMITED = /too many requests|rate limit|retry after|\b429\b|\b40034100\b/i;
/** LINE 这个月的条数用完了，也用 429 表示，等多久都没用 */
const USED_UP = /monthly limit/i;
/** 只和这个收件人有关的失败 */
const BLOCKED =
  /blocked by the user|user is deactivated|chat not found|bot was kicked|not a member|can't initiate|not enough rights|have no rights|write_forbidden|was deleted|was upgraded|missing (permissions|access)|unknown channel|\b(40054013|40054004)\b/i;

/** 没等到平台的回应，可能已经送到 */
const NO_ANSWER = /timeout|timed out|aborted|fetch failed|socket|ECONNRESET|terminated/i;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Row = { bot_id: string; content: string; total: number; started_at: number };
type Target = { position: number; peer_type: PeerType; peer_id: string };

const setLease = async (id: string, from: number, to: number) =>
  (await db.execute('UPDATE broadcasts SET lease_until = ? WHERE id = ? AND lease_until = ?', [to, id, from])).changes > 0;

/** 只有一个进程能拿到；返回占用到什么时候 */
async function claim(id: string): Promise<number | null> {
  const now = Date.now();
  const row = await db.queryOne<{ lease_until: number }>("SELECT lease_until FROM broadcasts WHERE id = ? AND status = 'sending'", [id]);
  if (!row || Number(row.lease_until) > now) return null;
  return (await setLease(id, Number(row.lease_until), now + LEASE_MS)) ? now + LEASE_MS : null;
}

async function send(bot: Bot, target: Target, written: string): Promise<{ state: TargetState; error?: string }> {
  const group = target.peer_type === 'group';
  const text = hasName(written) ? fillName(written, group ? '' : await platformName(bot, target.peer_id).catch(() => '')) : written;
  const message: Message = [{ type: 'text', data: { text: group ? text : withOptOut(text), ...(group ? { mentionAll: true } : {}) } }];
  const result = await withoutCheck(() => bot.sendMessage(group ? { type: 'group', groupId: target.peer_id } : { type: 'private', userId: target.peer_id }, message)).catch((e) => ({ success: false, error: String(e) }));
  if (result.success) {
    await recordBotMessage(bot, { peerType: target.peer_type, peerId: target.peer_id }, message, 'broadcast');
    return { state: 'sent' };
  }
  const error = (result.error || 'send failed').slice(0, 300);
  if (LIMITED.test(error)) return { state: 'todo', error };
  return { state: BLOCKED.test(error) ? 'blocked' : NO_ANSWER.test(error) ? 'unknown' : 'failed', error };
}

/** 发一次群发里还没发的，直到发完、停下或到了时间 */
export async function runBroadcast(id: string): Promise<void> {
  let lease = await claim(id);
  if (!lease) return;
  const deadline = Date.now() + BUDGET_MS;
  let free = 0;
  try {
    const row = (await db.queryOne<Row>('SELECT bot_id, content, total, started_at FROM broadcasts WHERE id = ?', [id]))!;
    const written = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM broadcast_targets WHERE broadcast_id = ?', [id]);
    // 名单没写完就中断了，不能只发一部分人
    if (Number(written?.n) !== Number(row.total)) return void (await stopBroadcast(row.bot_id, id, 'incomplete'));
    // 上次发到一半中断的，可能已经送到，不再发
    await db.execute("UPDATE broadcast_targets SET state = 'unknown' WHERE broadcast_id = ? AND state = 'sending'", [id]);

    let bot: Bot | null = null;
    let errors = 0;
    for (let i = 0; Date.now() < deadline; i++) {
      if (i % CHECK_EVERY === 0) {
        const config = await storage.getBot(row.bot_id);
        const adapter = isBotOn(config) ? adapterRegistry.get(config.platform) : undefined;
        // 约好以后主人的账号被停用了，也不再发
        const owner = config?.ownerId ? await storage.getUser(config.ownerId) : null;
        if (!config || !adapter || owner?.isActive === false) return void (await stopBroadcast(row.bot_id, id, 'botOff'));
        bot = adapter.getOrCreateBot(config);
      }
      if (lease - Date.now() < LEASE_MS - RENEW_MS) {
        const next = Date.now() + LEASE_MS;
        if (!(await setLease(id, lease, next))) return;
        lease = next;
      }
      const target = await db.queryOne<Target>(
        `SELECT t.position, t.peer_type, t.peer_id FROM broadcast_targets t JOIN broadcasts b ON b.id = t.broadcast_id
         WHERE t.broadcast_id = ? AND t.state = 'todo' AND b.status = 'sending' ORDER BY t.position LIMIT 1`,
        [id],
      );
      if (!target) {
        // 刚点了停止又接着发时，可能还有没发的，留给下一次
        await db.execute(
          `UPDATE broadcasts SET status = 'done' WHERE id = ? AND status = 'sending'
             AND NOT EXISTS (SELECT 1 FROM broadcast_targets WHERE broadcast_id = ? AND state = 'todo')`,
          [id, id],
        );
        return;
      }
      const mark = (state: TargetState, error: string | null = null, from: TargetState = 'sending') =>
        db.execute('UPDATE broadcast_targets SET state = ?, error = ? WHERE broadcast_id = ? AND position = ? AND state = ?', [
          state,
          error,
          id,
          target.position,
          from,
        ]);
      // 发到一半时退订的也不再发
      if (target.peer_type === 'contact' && (await isOptedOut(row.bot_id, target.peer_id))) {
        await mark('skipped', null, 'todo');
        continue;
      }
      if (!(await mark('sending', null, 'todo')).changes) continue;
      const { state, error } = await send(bot!, target, row.content);
      await mark(state, error);
      if (state === 'todo') {
        if (USED_UP.test(error!)) return void (await stopBroadcast(row.bot_id, id, 'quota'));
        if (Date.now() - Number(row.started_at) > GIVE_UP_MS) return void (await stopBroadcast(row.bot_id, id, 'limited'));
        const seconds = Number(/retry after (\d+)/i.exec(error!)?.[1] ?? 60);
        free = Date.now() + Math.min(seconds, 3600) * 1000;
        return;
      }
      errors = state === 'failed' || state === 'unknown' ? errors + 1 : 0;
      if (errors >= MAX_ERRORS_IN_ROW) return void (await stopBroadcast(row.bot_id, id, 'errors'));
      await pause(gapOf(bot!.platform));
    }
  } finally {
    await setLease(id, lease, free).catch((e) => console.error('[broadcast] release failed', { id }, e));
  }
}

/** 到时间的开始发，也接着发因为重启、超时或限流停下的群发 */
export async function resumeBroadcasts(): Promise<void> {
  await startPlanned().catch(() => undefined);
  const rows = await db
    .query<{ id: string }>("SELECT id FROM broadcasts WHERE status = 'sending' AND lease_until <= ? ORDER BY created_at LIMIT 20", [Date.now()])
    // 刚升级、还没执行数据库迁移时没有这张表
    .catch(() => []);
  await Promise.all(rows.map((x) => runBroadcast(x.id).catch((e) => console.error('[broadcast] failed', { id: x.id }, e))));
}

/** 响应之后再发，不让页面等 */
export function startBroadcast(id: string): void {
  after(() => runBroadcast(id).catch((e) => console.error('[broadcast] failed', { id }, e)));
}
