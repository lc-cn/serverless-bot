import { assistantPeers } from '@/lib/assistant/people';
import { canBroadcastToPeople } from '@/lib/bots/platform-abilities';
import { db } from '@/lib/data-layer';
import type { PeerType } from '@/lib/persistence/chat-store';
import { keyOfPeer, lookOfPeers } from '@/lib/chat/peer-name';
import type { BotConfig } from '@/types';
import { MAX_AUDIENCE, MAX_PER_DAY, MAX_PLANNED } from './rules';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 90 * DAY_MS;
const INSERT_BATCH = 100;
const RECENT = 5;
/** 正在发的进程至少这么久没有动静，才由别的进程接着发。发一条最慢要两分钟左右 */
export const LEASE_MS = 5 * 60 * 1000;

export type Peer = { type: PeerType; id: string; name: string; /** 主人贴的标签，只在选人时用 */ tags?: string[] };
export type StopReason = 'user' | 'errors' | 'limited' | 'quota' | 'botOff' | 'incomplete' | 'late';
/** blocked：对方拉黑了、退群了或没有发言权限；unknown：发到一半中断，不确定有没有送到 */
export type TargetState = 'todo' | 'sending' | 'sent' | 'failed' | 'blocked' | 'skipped' | 'unknown';
export type Broadcast = {
  id: string;
  text: string;
  /** planned：约好了时间，还没到 */
  status: 'planned' | 'sending' | 'done' | 'stopped';
  reason: StopReason | null;
  createdAt: number;
  /** 什么时候开始发，或打算什么时候发 */
  startsAt: number;
  total: number;
  counts: Record<TargetState, number>;
};
export type Target = { type: PeerType; name: string; state: TargetState; error: string | null };
/** 名单一次最多列出这么多 */
export const MAX_LISTED = 300;

/** 能群发给谁：私聊过机器人的人（不含退订的）和机器人所在的群。找的是主人个人账号的不算：会以他个人的名义发，像骚扰 */
export async function listAudience(bot: Pick<BotConfig, 'id' | 'platform'>): Promise<{ peers: Peer[]; optedOut: number }> {
  const [talked, groups, out, tagged, helped] = await Promise.all([
    canBroadcastToPeople(bot.platform)
      ? db.query<{ id: string }>(
          `SELECT m.peer_id AS id FROM messages m
           WHERE m.bot_id = ? AND m.platform = ? AND m.peer_type = 'contact' AND m.role = 'user' AND m.peer_id <> ''
             ${bot.platform === 'telegram' ? "AND m.peer_id NOT LIKE '%@%'" : ''}
             AND NOT EXISTS (SELECT 1 FROM broadcast_optouts o WHERE o.bot_id = m.bot_id AND o.peer_id = m.peer_id)
           GROUP BY m.peer_id ORDER BY MAX(m.created_at) DESC LIMIT ${MAX_AUDIENCE}`,
          [bot.id, bot.platform],
        )
      : [],
    db.query<{ id: string }>(
      `SELECT group_id AS id FROM \`groups\` WHERE bot_id = ? AND platform = ? ORDER BY updated_at DESC LIMIT ${MAX_AUDIENCE}`,
      [bot.id, bot.platform],
    ),
    db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM broadcast_optouts WHERE bot_id = ?', [bot.id]),
    // 还没执行数据库迁移时没有这张表
    db.query<{ peer_id: string; tag: string }>('SELECT peer_id, tag FROM customer_tags WHERE bot_id = ? ORDER BY tag', [bot.id]).catch(() => []),
    assistantPeers([bot.id]),
  ]);
  const people = talked.filter((x) => !helped.has(`${bot.id}\n${x.id}`));
  const tagsOf = Map.groupBy(tagged, (x) => String(x.peer_id));
  const peers = [...people.map((x) => ({ type: 'contact' as const, id: String(x.id) })), ...groups.map((x) => ({ type: 'group' as const, id: String(x.id) }))];
  const looks = await lookOfPeers(bot, peers);
  return { peers: peers.map((x) => {
    const tags = x.type === 'contact' ? tagsOf.get(x.id)?.map((y) => y.tag) : undefined;
    return { ...x, name: looks.get(keyOfPeer(x))!.name, ...(tags ? { tags } : {}) };
  }), optedOut: Number(out?.n ?? 0) };
}

const sameBroadcast = (botId: string, id: string) =>
  db.queryOne<{ status: Broadcast['status']; lease_until: number }>('SELECT status, lease_until FROM broadcasts WHERE id = ? AND bot_id = ?', [id, botId]);

/** 约好的那一次写到一半进程就没了，名单不全：去掉，让这次重新来 */
const dropUnfinished = (botId: string, id: string) =>
  db.execute(
    `DELETE FROM broadcasts WHERE id = ? AND bot_id = ? AND status = 'planned' AND lease_until > 0 AND lease_until <= ?`,
    [id, botId, Date.now()],
  );

/**
 * 建一次群发。id 由页面给出，重复提交同一次不会再发一遍。
 * 同一个机器人一次只发一个；约好时间的到时候再排队。
 */
export async function createBroadcast(
  botId: string,
  { id, text, peers, sendAt }: { id: string; text: string; peers: Peer[]; sendAt?: number },
): Promise<'created' | 'exists' | 'busy' | 'tooMany' | 'tooManyPlanned'> {
  await dropUnfinished(botId, id);
  const same = await sameBroadcast(botId, id);
  // 约好的名单还在写，或写到一半断了：不能说已经约好
  if (same) return same.status === 'planned' && Number(same.lease_until) > 0 ? 'busy' : 'exists';
  const now = Date.now();
  await db.execute('DELETE FROM broadcasts WHERE bot_id = ? AND created_at < ?', [botId, now - KEEP_MS]);
  // 按打算发的那天算，不按约的那天算
  const startsAt = sendAt ?? now;
  const today = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM broadcasts WHERE bot_id = ? AND started_at > ? AND started_at <= ?', [botId, startsAt - DAY_MS, startsAt]);
  if (Number(today?.n ?? 0) >= MAX_PER_DAY) return 'tooMany';
  if (sendAt) {
    const open = await db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM broadcasts WHERE bot_id = ? AND status = 'planned'", [botId]);
    if (Number(open?.n ?? 0) >= MAX_PLANNED) return 'tooManyPlanned';
  }
  // 名单写完之前占着，不让别的进程开始发
  const { changes } = await db.execute(
    `INSERT INTO broadcasts (id, bot_id, content, total, status, reason, lease_until, started_at, created_at)
     SELECT ?, ?, ?, ?, ?, NULL, ?, ?, ? FROM (SELECT 1 AS one) x
     ${sendAt ? '' : "WHERE NOT EXISTS (SELECT 1 FROM broadcasts WHERE bot_id = ? AND status = 'sending')"}`,
    [id, botId, text, peers.length, sendAt ? 'planned' : 'sending', now + LEASE_MS, startsAt, now, ...(sendAt ? [] : [botId])],
  );
  if (!changes) return (await sameBroadcast(botId, id)) ? 'exists' : 'busy';
  try {
    for (let from = 0; from < peers.length; from += INSERT_BATCH) {
      const batch = peers.slice(from, from + INSERT_BATCH);
      await db.execute(
        `INSERT INTO broadcast_targets (broadcast_id, position, peer_type, peer_id, name, state) VALUES ${batch.map(() => "(?, ?, ?, ?, ?, 'todo')").join(', ')}`,
        batch.flatMap((p, i) => [id, from + i, p.type, p.id, p.name.slice(0, 200)]),
      );
    }
  } catch (e) {
    // 名单没写完就当没有这一次，再点一次可以重新来；不能让主人以为约好了
    await db.execute('DELETE FROM broadcasts WHERE id = ?', [id]).catch(() => undefined);
    throw e;
  }
  await db.execute('UPDATE broadcasts SET lease_until = 0 WHERE id = ?', [id]);
  return 'created';
}

export async function listBroadcasts(botId: string): Promise<Broadcast[]> {
  type Row = { id: string; content: string; status: Broadcast['status']; reason: StopReason | null; total: number; started_at: number; created_at: number };
  const select = 'SELECT id, content, status, reason, total, started_at, created_at FROM broadcasts WHERE bot_id = ?';
  // 约好的和正在发的一定要列出来，才看得到、停得下
  const rows = (
    await Promise.all([
      db.query<Row>(`${select} AND status = 'planned' AND lease_until = 0 ORDER BY started_at`, [botId]),
      db.query<Row>(`${select} AND status = 'sending'`, [botId]),
      db.query<Row>(`${select} AND status NOT IN ('planned', 'sending') ORDER BY started_at DESC LIMIT ${RECENT}`, [botId]),
    ])
  ).flat();
  return Promise.all(
    rows.map(async (row) => {
      const states = await db.query<{ state: TargetState; n: number }>(
        'SELECT state, COUNT(*) AS n FROM broadcast_targets WHERE broadcast_id = ? GROUP BY state',
        [row.id],
      );
      const counts = { todo: 0, sending: 0, sent: 0, failed: 0, blocked: 0, skipped: 0, unknown: 0 };
      for (const { state, n } of states) counts[state] = Number(n);
      return {
        id: row.id,
        text: row.content,
        status: row.status,
        reason: row.reason,
        createdAt: Number(row.created_at),
        startsAt: Number(row.started_at),
        total: Number(row.total),
        counts,
      };
    }),
  );
}

/** 谁收到了、谁没收到。没收到的排在前面 */
export async function listTargets(botId: string, id: string): Promise<Target[]> {
  const rows = await db.query<{ peer_type: PeerType; name: string; state: TargetState; error: string | null }>(
    `SELECT t.peer_type, t.name, t.state, t.error FROM broadcast_targets t JOIN broadcasts b ON b.id = t.broadcast_id
     WHERE t.broadcast_id = ? AND b.bot_id = ?
     ORDER BY CASE WHEN t.state IN ('sent', 'sending', 'todo') THEN 1 ELSE 0 END, CASE WHEN t.state = 'todo' THEN 1 ELSE 0 END, t.position
     LIMIT ${MAX_LISTED}`,
    [id, botId],
  );
  return rows.map(({ peer_type: type, name, state, error }) => ({ type, name, state, error }));
}

export async function stopBroadcast(botId: string, id: string, reason: StopReason): Promise<boolean> {
  const { changes } = await db.execute("UPDATE broadcasts SET status = 'stopped', reason = ? WHERE id = ? AND bot_id = ? AND status = 'sending'", [reason, id, botId]);
  return changes > 0;
}

/** 还没到时间的，取消就是没有这回事 */
export async function cancelPlanned(botId: string, id: string): Promise<boolean> {
  const { changes } = await db.execute("DELETE FROM broadcasts WHERE id = ? AND bot_id = ? AND status = 'planned'", [id, botId]);
  return changes > 0;
}

/** 到时间时服务停着，晚了这么久就不再自动发：通知可能已经过时 */
const LATE_MS = 12 * 60 * 60 * 1000;

/** 把到时间的改成正在发。同一个机器人正在发别的时，等它发完 */
export async function startPlanned(now = Date.now()): Promise<void> {
  await db.execute("UPDATE broadcasts SET status = 'stopped', reason = 'late', lease_until = 0 WHERE status = 'planned' AND started_at < ?", [now - LATE_MS]);
  const due = await db.query<{ id: string; bot_id: string }>("SELECT id, bot_id FROM broadcasts WHERE status = 'planned' AND started_at <= ? AND lease_until <= ? ORDER BY started_at LIMIT 50", [now, now]);
  for (const { id, bot_id: botId } of due) {
    await db
      .execute(
        `UPDATE broadcasts SET status = 'sending', lease_until = 0 WHERE id = ? AND status = 'planned'
           AND NOT EXISTS (SELECT 1 FROM (SELECT id FROM broadcasts WHERE bot_id = ? AND status = 'sending') busy)`,
        [id, botId],
      )
      // 一个没改成不耽误别的，下一分钟再来
      .catch((e) => console.error('[broadcast] start planned failed', { id }, e));
  }
}

/** 接着发剩下的。已经有别的在发时不行 */
export async function resumeBroadcast(botId: string, id: string): Promise<boolean> {
  const { changes } = await db.execute(
    `UPDATE broadcasts SET status = 'sending', reason = NULL, started_at = ?
     WHERE id = ? AND bot_id = ? AND status = 'stopped' AND COALESCE(reason, '') <> 'incomplete'
       AND NOT EXISTS (SELECT 1 FROM (SELECT id FROM broadcasts WHERE bot_id = ? AND status = 'sending') busy)`,
    [Date.now(), id, botId, botId],
  );
  return changes > 0;
}

export const isOptedOut = async (botId: string, peerId: string) =>
  Boolean(await db.queryOne('SELECT 1 AS one FROM broadcast_optouts WHERE bot_id = ? AND peer_id = ?', [botId, peerId]));

/** 收到过这个机器人的群发；没有确认送到的也算 */
export const hasReceived = async (botId: string, peerId: string) =>
  Boolean(
    await db.queryOne(
      `SELECT 1 AS one FROM broadcast_targets t JOIN broadcasts b ON b.id = t.broadcast_id
       WHERE t.peer_id = ? AND t.peer_type = 'contact' AND t.state IN ('sent', 'sending', 'unknown', 'failed') AND b.bot_id = ? LIMIT 1`,
      [peerId, botId],
    ),
  );

export const optOut = (botId: string, peerId: string) =>
  db.execute('REPLACE INTO broadcast_optouts (bot_id, peer_id, created_at) VALUES (?, ?, ?)', [botId, peerId, Date.now()]);
export const optIn = (botId: string, peerId: string) =>
  db.execute('DELETE FROM broadcast_optouts WHERE bot_id = ? AND peer_id = ?', [botId, peerId]);
