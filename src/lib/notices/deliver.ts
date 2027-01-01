import { randomUUID } from 'node:crypto';
import { adapterRegistry, type Bot } from '@/core';
import { getUserPermissions } from '@/lib/auth/admin';
import { userCanAccessBot } from '@/lib/auth/permissions';
import { isBotPaused } from '@/lib/bots/bot-settings';
import { fillName, hasName } from '@/lib/bots/fill-name';
import { canHoldSockets } from '@/lib/bots/gateway-socket';
import { hookKind } from '@/lib/bots/hook-notice';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { hookParts, sendToHook } from '@/lib/bots/owner-notice';
import { messageText } from '@/lib/chat/message-text';
import { platformName } from '@/lib/chat/peer-name';
import { recordBotMessage } from '@/lib/chat/record-history';
import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { storage } from '@/lib/persistence';
import { isOptedOut } from '@/lib/broadcast/store';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotConfig, Message, SendResult } from '@/types';
import { cancelOne, dropOldLate, fillTargets, getOutgoing, isRetry, listTargets, toOutgoing, type Body, type Outgoing, type OutgoingTarget, type TargetState } from './outbox';
import { fillNotice } from './fill';
import { isStopped } from './stops';
import { getNotice } from './store';
import { notePaced, paceWait } from './pace';
import { troubleOf, waitOf } from './send-errors';
import { openAddress, type Target } from './targets';
import { tellTrouble } from './tell';
import '@/adapters';

/**
 * 把排好的消息发出去。每个机器人一条道，一条条发，互不耽误；占住以后才发，占用过期的当成不确定，不再发。
 */

/** 一次最多发这么久，剩下的由每分钟一次的检查接着发。小于接口的 maxDuration */
const BUDGET_MS = 230_000;
/** QQ 排队可能等几分钟，发的时候一直续 */
const LEASE_MS = 2 * 60_000;
const RENEW_MS = 30_000;
const MINUTE_MS = 60_000;
/** 确定没发出去的，隔这么久再试，一共再试三次 */
const RETRY_MS = [30_000, 2 * 60_000, 4 * 60_000];
const MAX_LANES = 10;

/** 启动代码和接口是分开打包的，放在全局才是同一份。lanes 的值表示发的时候又来了新的 */
const state = ((globalThis as { __noticeDelivery?: { lanes: Map<string, boolean>; stopping: boolean } }).__noticeDelivery ??= (() => {
  const fresh = { lanes: new Map<string, boolean>(), stopping: false };
  // 重启时不再发新的，正在发的发完；没发的由新的进程接着发
  if (canHoldSockets()) process.once('SIGTERM', () => void (fresh.stopping = true));
  return fresh;
})());

/** 到时间的都发出去，也接着做因为重启停下的 */
export async function deliverOutgoing(budgetMs = BUDGET_MS): Promise<void> {
  const deadline = Date.now() + budgetMs;
  try {
    await recover();
    const rows = await db.query<{ bot_id: string }>(
      "SELECT DISTINCT o.bot_id FROM outgoing_targets t JOIN outgoing o ON o.id = t.outgoing_id WHERE t.state = 'todo' AND t.next_at <= ? AND o.status = 'ready'",
      [Date.now()],
    );
    const bots = rows.map((x) => String(x.bot_id));
    const work = async () => {
      for (let id = bots.shift(); id; id = bots.shift()) await runLane(id, deadline);
    };
    await Promise.all(Array.from({ length: MAX_LANES }, work));
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这张表
    if (!isMissingTable(e)) console.error('[notices] deliver failed', e);
  }
}

/** 接着做中途断了的：没写完收件人的、占用过期的、发完了还没记结果的 */
async function recover(): Promise<void> {
  const now = Date.now();
  for (const row of await db.query<Record<string, unknown>>("SELECT * FROM outgoing WHERE status = 'filling' ORDER BY created_at LIMIT 200")) await guard(String(row.id), () => (row.source_kind === 'notice' ? fillNotice : fillTargets)(toOutgoing(row)));
  await db.execute("UPDATE outgoing_targets SET state = 'unknown', lease_token = NULL WHERE state = 'sending' AND lease_until < ?", [now]);
  const finished = await db.query<{ id: string }>(
    "SELECT id FROM outgoing WHERE status = 'ready' AND total > 0 AND NOT EXISTS (SELECT 1 FROM outgoing_targets t WHERE t.outgoing_id = outgoing.id AND t.state IN ('todo', 'sending')) LIMIT 200",
  );
  for (const { id } of finished) await guard(id, () => settle(id));
}

/** 一条出错不耽误别的 */
const guard = (id: string, run: () => Promise<unknown>) => run().catch((e) => console.error('[notices] failed', { id }, String(e).slice(0, 300)));

async function runLane(botId: string, deadline: number): Promise<void> {
  if (state.lanes.has(botId)) return void state.lanes.set(botId, true);
  state.lanes.set(botId, false);
  try {
    while (!state.stopping && Date.now() < deadline) {
      const row = await db.queryOne<{ outgoing_id: string; position: number }>(
        `SELECT t.outgoing_id, t.position FROM outgoing_targets t JOIN outgoing o ON o.id = t.outgoing_id
         WHERE o.bot_id = ? AND o.status = 'ready' AND t.state = 'todo' AND t.next_at <= ? ORDER BY t.next_at, o.created_at, t.outgoing_id, t.position LIMIT 1`,
        [botId, Date.now()],
      );
      if (row) await sendOne(String(row.outgoing_id), Number(row.position));
      else if (state.lanes.get(botId)) state.lanes.set(botId, false);
      else break;
    }
  } catch (e) {
    console.error('[notices] lane failed', { botId }, String(e).slice(0, 300));
  } finally {
    state.lanes.delete(botId);
  }
}

/** 发给一个收件人。每次进来都会让这一行往前走一步，不会原地打转 */
async function sendOne(outgoingId: string, position: number): Promise<void> {
  const row = await getOutgoing(outgoingId);
  if (!row) return;
  if (!row.body) return cancelOne(row.id, row.source.kind, 'unreadable');
  if (Date.now() > row.expiresAt) {
    await db.execute("UPDATE outgoing_targets SET state = 'late' WHERE outgoing_id = ? AND state = 'todo'", [row.id]);
    return settle(row.id);
  }
  const ready = await whoSends(row);
  if (typeof ready === 'string') return cancelOne(row.id, row.source.kind, ready);
  const target = row.body.targets[position];
  // 主人刚换了收件人，排着的还没来得及取消
  if (row.source.kind === 'notice' && !(await getNotice(row.source.id))?.targets.some((t) => JSON.stringify(t) === JSON.stringify(target))) return cancelOne(row.id, 'notice', 'edited');
  // 退订了群发的人，也不给他发自动消息。定时消息是主人约好的，照发
  if (row.source.kind === 'notice' && target.type === 'private' && (await isOptedOut(row.botId, target.id))) {
    await db.execute("UPDATE outgoing_targets SET state = 'skipped', error = 'optedOut' WHERE outgoing_id = ? AND position = ? AND state = 'todo'", [row.id, position]);
    return settle(row.id);
  }
  const wait = paceWait(row.botId, ready.platform, target);
  const postpone = (ms: number) => db.execute("UPDATE outgoing_targets SET next_at = ? WHERE outgoing_id = ? AND position = ? AND state = 'todo'", [Date.now() + ms, row.id, position]);
  if (wait > 0) return void (await postpone(wait));

  // 和自动回复共用每分钟的次数，用完了等下一分钟
  if (!(await allowBotAction(ready.ownerId || row.botId))) return void (await postpone(MINUTE_MS));

  const token = randomUUID();
  let lost: unknown;
  await db.execute(
    `UPDATE outgoing_targets SET state = 'sending', attempts = attempts + 1, lease_until = ?, lease_token = ?
     WHERE outgoing_id = ? AND position = ? AND state = 'todo' AND EXISTS (SELECT 1 FROM outgoing o WHERE o.id = ? AND o.status = 'ready')`,
    [Date.now() + LEASE_MS, token, row.id, position, row.id],
  ).catch((e) => (lost = e));
  // 看编号而不是改了几行：可能写进去了，只是没收到数据库的回应
  const mine = await db.queryOne<{ attempts: number }>("SELECT attempts FROM outgoing_targets WHERE outgoing_id = ? AND position = ? AND state = 'sending' AND lease_token = ?", [row.id, position, token]);
  if (!mine) {
    if (lost) throw lost;
    return;
  }

  const mark = (next: TargetState, error: string | null, nextAt: number | null = null) =>
    db.execute(
      `UPDATE outgoing_targets SET state = ?, error = ?, sent_at = ?, lease_token = NULL${nextAt === null ? '' : ', next_at = ?'} WHERE outgoing_id = ? AND position = ? AND state = 'sending' AND lease_token = ?`,
      [next, error, next === 'sent' ? Date.now() : null, ...(nextAt === null ? [] : [nextAt]), row.id, position, token],
    );
  const renew = setInterval(() => {
    db.execute("UPDATE outgoing_targets SET lease_until = ? WHERE outgoing_id = ? AND position = ? AND state = 'sending' AND lease_token = ?", [Date.now() + LEASE_MS, row.id, position, token]).catch(() => undefined);
  }, RENEW_MS);
  let result: SendResult;
  try {
    for (let n = postsFor(target, row.body); n > 0; n--) notePaced(row.botId, ready.platform, target);
    result = await sendTo(ready, target, row.body).catch((e) => ({ success: false, error: String(e) }));
  } finally {
    clearInterval(renew);
  }
  const error = result.success ? null : (result.error || 'send failed').slice(0, 300);
  const trouble = error === null ? null : troubleOf(error);
  const attempts = Number(mine.attempts);
  /** 还来得及就过一会儿再发 */
  const again = trouble === 'limited' ? waitOf(error!) : trouble === 'failed' ? RETRY_MS[attempts - 1] : undefined;
  if (error === null) await mark('sent', null);
  else if (result.partial) await mark('partial', error);
  else if (trouble === 'blocked' || trouble === 'unknown') await mark(trouble, error);
  else if (again !== undefined && Date.now() + again < row.expiresAt) {
    await mark('todo', error, Date.now() + again);
    if ((await getOutgoing(row.id))?.status !== 'cancelled') return;
    // 发的时候整条被取消了，不会再试
    await db.execute("UPDATE outgoing_targets SET state = 'skipped' WHERE outgoing_id = ? AND position = ? AND state = 'todo'", [row.id, position]);
  }
  else await mark('failed', error);
  await settle(row.id);
}

/** 发给这里要占几条的次数：群机器人的长内容会分几条 */
function postsFor(target: Target, { message }: Body): number {
  const kind = target.type === 'hook' && hookKind(openAddress(target));
  return kind ? hookParts(kind, messageText(message)).length : 1;
}

/** 没连上数据库时什么都查不到，不能当成删了、停了 */
export function assertConnected(): void {
  if (db.connected?.() === false) throw new Error('database is not connected');
}

/** 现在还能不能发：每个人发之前都看一遍，停用、暂停、换了主人都马上算数。不能时返回原因 */
async function whoSends(row: Outgoing): Promise<Bot | string> {
  const source = await sourceOf(row);
  if (!source) {
    assertConnected();
    return 'gone';
  }
  if (source.stopped) return 'stopped';
  if (!source.enabled && !isRetry(row)) return 'disabled';
  if (source.botId !== row.botId) return 'changed';
  // 自动消息只有主人能建，机器人归别人以后不再发
  if (row.source.kind === 'notice' && (await storage.getBot(row.botId))?.ownerId !== source.ownerId) {
    assertConnected();
    return 'owner';
  }
  const ready = await usableBot(await storage.getBot(row.botId), source.ownerId);
  if (typeof ready === 'string') assertConnected();
  return ready;
}

/** 这个人的定时消息现在能不能用这个机器人发。返回字符串时是不能发的原因 */
export async function usableBot(config: BotConfig | null, ownerId: string): Promise<Bot | 'botOff' | 'owner' | 'platform'> {
  if (!isBotOn(config) || (await isBotPaused(config.id))) return 'botOff';
  const owner = await storage.getUser(ownerId);
  // 与控制台同一套规则：没有归属的机器人只有管理员的任务能用
  if (!owner || owner.isActive === false || !userCanAccessBot({ user: { id: ownerId, permissions: await getUserPermissions(ownerId) } }, config)) return 'owner';
  return adapterRegistry.get(config.platform)?.getOrCreateBot(config) ?? 'platform';
}

type SourceRow = { ownerId: string; botId: string; enabled: boolean; /** 管理员停掉的，补发也不行 */ stopped?: boolean; name: string };

async function sourceOf({ source }: Outgoing): Promise<SourceRow | null> {
  if (source.kind === 'notice') {
    const notice = await getNotice(source.id);
    return notice && { ...notice, stopped: await isStopped(notice.ownerId, notice) };
  }
  if (source.kind !== 'schedule') return null;
  const row = await db.queryOne<Record<string, unknown>>('SELECT owner_id, bot_id, enabled, name FROM scheduled_tasks WHERE id = ?', [source.id]);
  return row && { ownerId: String(row.owner_id), botId: String(row.bot_id), enabled: Number(row.enabled) === 1, name: String(row.name) };
}

/** 发一次。试发也用它 */
export async function sendTo(bot: Bot, target: Target, body: Pick<Body, 'message' | 'full' | 'byOwner' | 'note'> & { /** 试发时不真的提醒全体 */ quiet?: boolean }): Promise<SendResult> {
  const { type, id } = target;
  const named = body.byOwner && body.message.some((s) => s.type === 'text' && hasName(String(s.data.text)));
  const name = named && type === 'private' ? await platformName(bot, id).catch(() => '') : '';
  const message: Message = body.byOwner
    ? body.message.map((s) => (s.type === 'text' ? { ...s, data: { ...s.data, text: fillName(String(s.data.text), name), ...(type === 'group' && !body.quiet ? { mentionAll: true } : {}) } } : s))
    : type === 'private' && body.full
      ? body.full
      : body.message;
  if (type === 'hook') return sendToHook(bot, openAddress(target), messageText(message));
  const result = await bot.sendMessage(type === 'group' ? { type, groupId: id } : { type, userId: id }, message);
  if (result.success) await recordBotMessage(bot, { peerType: type === 'group' ? 'group' : 'contact', peerId: id }, body.note ? [{ type: 'text', data: { text: body.note } }] : message);
  return result;
}

export const outcomeOf = (targets: readonly OutgoingTarget[]) => {
  const count = (...states: TargetState[]) => targets.filter((t) => states.includes(t.state)).length;
  const sent = count('sent', 'skipped');
  if (sent === targets.length) return 'ok' as const;
  if (count('late') === targets.length) return 'late' as const;
  if (sent || count('partial')) return 'partial' as const;
  return count('unknown') === targets.length ? ('unsure' as const) : ('error' as const);
};

/** 全部收件人都有结果以后，记下来；没发成的告诉主人。先记再改状态，中途断了会再来一遍 */
async function settle(id: string): Promise<void> {
  const row = await getOutgoing(id);
  if (!row || (row.status !== 'ready' && row.status !== 'cancelled')) return;
  const targets = (await listTargets([id])).get(id) ?? [];
  const pending = row.status === 'cancelled' ? ['sending'] : ['sending', 'todo'];
  if (targets.length < row.total || targets.some((t) => pending.includes(t.state))) return;
  const missed = targets.filter((t) => t.state !== 'sent' && t.state !== 'skipped');
  if (row.status === 'cancelled') {
    // 取消时正在发的那个，现在有结果了
    const some = (...states: TargetState[]) => targets.some((t) => states.includes(t.state));
    const outcome = targets.every((t) => t.state === 'sent') ? 'ok' : some('sent', 'partial') ? 'partial' : some('unknown') ? 'unsure' : null;
    if (row.source.kind === 'schedule' && outcome) await storage.finishScheduledTaskRun(id, { finishedAt: Date.now(), outcome, errorMessage: row.reason ?? undefined });
    return;
  }
  const outcome = outcomeOf(targets);
  if (row.source.kind === 'schedule') {
    await storage.finishScheduledTaskRun(id, { finishedAt: Date.now(), outcome, errorMessage: missed.find((t) => t.error)?.error ?? undefined });
  }
  if (outcome !== 'ok') {
    const source = await sourceOf(row);
    if (source) await tellTrouble({ botId: row.botId, ownerId: source.ownerId, source: row.source, name: source.name, trouble: outcome, missed: outcome === 'late' ? [] : missed });
  }
  await db.execute("UPDATE outgoing SET status = ? WHERE id = ? AND status = 'ready'", [outcome === 'late' ? 'late' : 'done', id]);
  // 自动消息每一条说的都是不同的事，不能只留最近一次
  if (outcome === 'late' && row.source.kind !== 'notice') await dropOldLate(row);
}
