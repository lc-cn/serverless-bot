import type { ChatPeer } from '@/lib/bots/bot-settings';
import { db } from '@/lib/data-layer';
import { finishReminders, reopenReminders } from '@/lib/follow-ups/store';
import type { PeerType } from '@/lib/persistence/chat-store';
import { announce } from './live';

/** upset 着急或不满；human 要找真人；filled 问的资料都答完了；left 下班时留的言；due 到了约好跟进的时间；unsent 约好发给他的没发出去；unsure 机器人没答上来；failed 回复出错；missed 暂停或接手时说的话还没人回。要紧的在前 */
export const REASONS = ['upset', 'human', 'filled', 'left', 'due', 'unsent', 'unsure', 'failed', 'missed'] as const;
export type WaitingReason = (typeof REASONS)[number];
/** 过了这么久还没回的，不再算在等 */
export const WAITING_MS = 7 * 24 * 60 * 60 * 1000;
/** done：主人看过，不用回了 */
type Mark = { reason: WaitingReason | 'done'; at: number };

const keyOf = (peer: ChatPeer) => `${peer.peerType}:${peer.peerId}`;

const save = async (botId: string, peer: ChatPeer, reason: Mark['reason'], at = Date.now()) => {
  await db.execute('REPLACE INTO waiting_chats (bot_id, peer_type, peer_id, reason, marked_at) VALUES (?, ?, ?, ?, ?)', [
    botId,
    peer.peerType,
    peer.peerId,
    reason,
    at,
  ]);
  announce(botId, peer);
};

/** 标成“等你回复”。已经标过的保留更要紧的原因。没有这张表（刚升级、还没迁移）时不影响回复。返回有没有换成这个原因 */
export async function markWaiting(botId: string, peer: ChatPeer, reason: WaitingReason): Promise<boolean> {
  try {
    const row = await db.queryOne<{ reason: string; marked_at: number }>(
      'SELECT reason, marked_at FROM waiting_chats WHERE bot_id = ? AND peer_type = ? AND peer_id = ?',
      [botId, peer.peerType, peer.peerId],
    );
    const old = REASONS.indexOf(row?.reason as WaitingReason);
    const stale = Number(row?.marked_at) < Date.now() - WAITING_MS;
    // 又填完一份资料是新的事，从这次重新算
    const another = (reason === 'filled' || reason === 'due') && row?.reason === reason;
    if (old >= 0 && old <= REASONS.indexOf(reason) && !stale && !another) return false;
    await save(botId, peer, reason);
    return true;
  } catch (e) {
    console.warn('[Chat] mark waiting failed', e);
    return false;
  }
}

/** 点错了“不用回了”，放回去，从原来的时间接着等。reason 为 null 时原来没有标过，只是没人回。这会儿又有了新的原因就不动 */
export async function restoreWaiting(botId: string, peer: ChatPeer, reason: WaitingReason | null, since = Date.now()): Promise<void> {
  const now = await listWaiting(botId).catch(() => null);
  if (now?.get(keyOf(peer))?.reason !== 'done') return;
  if (!reason) return clearWaiting(botId, peer);
  await reopenReminders(botId, peer.peerId).catch((e) => console.warn('[Chat] reopen reminder failed', e));
  await save(botId, peer, reason, Math.min(since, Date.now())).catch((e) => console.warn('[Chat] restore waiting failed', e));
}

/** 主人说不用回了 */
export async function markHandled(botId: string, peer: ChatPeer): Promise<void> {
  await finishReminders(botId, peer.peerId);
  await save(botId, peer, 'done');
}

/** 主人回复了；only：机器人又答上来了，只去掉这一种 */
export async function clearWaiting(botId: string, peer: ChatPeer, only?: WaitingReason): Promise<void> {
  const reminders = only ? undefined : finishReminders(botId, peer.peerId);
  await db
    .execute(`DELETE FROM waiting_chats WHERE bot_id = ? AND peer_type = ? AND peer_id = ?${only ? ' AND reason = ?' : ''}`, [
      botId,
      peer.peerType,
      peer.peerId,
      ...(only ? [only] : []),
    ])
    .then(({ changes }) => {
      if (changes > 0) announce(botId, peer);
    })
    .catch((e) => console.warn('[Chat] clear waiting failed', e));
  await reminders;
}

/** 这个会话在等什么、从什么时候开始 */
export async function getWaiting(botId: string, peer: ChatPeer): Promise<{ reason: WaitingReason; at: number } | null> {
  const row = await db
    .queryOne<{ reason: Mark['reason']; marked_at: number }>('SELECT reason, marked_at FROM waiting_chats WHERE bot_id = ? AND peer_type = ? AND peer_id = ?', [botId, peer.peerType, peer.peerId])
    .catch(() => null);
  return row && row.reason !== 'done' ? { reason: row.reason, at: Number(row.marked_at) } : null;
}

/** 键是 contact:编号 或 group:编号 */
export async function listWaiting(botId: string): Promise<Map<string, Mark>> {
  const rows = await db.query<{ peer_type: PeerType; peer_id: string; reason: Mark['reason']; marked_at: number }>(
    'SELECT peer_type, peer_id, reason, marked_at FROM waiting_chats WHERE bot_id = ?',
    [botId],
  );
  return new Map(rows.map((r) => [keyOf({ peerType: r.peer_type, peerId: r.peer_id }), { reason: r.reason, at: Number(r.marked_at) }]));
}
