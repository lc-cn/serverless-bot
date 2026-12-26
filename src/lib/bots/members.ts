import { createHash, randomBytes } from 'node:crypto';
import { db } from '@/lib/data-layer';
import type { ChatPeer } from './bot-settings';

/** 和主人一起接待的同事。只能看会话、回客人；机器人的设置、名单导出和群发仍然只有主人能动 */

export const MAX_MEMBERS = 20;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

export type Member = { id: string; name: string };

const nameOf = (row: { id: string; name: string | null; email?: string | null }) => row.name?.trim() || row.email?.split('@')[0] || row.id.slice(0, 6);

export async function isMember(botId: string, userId: string): Promise<boolean> {
  // 还没执行数据库迁移时没有这张表，按不是同事处理
  return Boolean(await db.queryOne('SELECT user_id FROM bot_members WHERE bot_id = ? AND user_id = ?', [botId, userId]).catch(() => null));
}

/** 别人请我一起接待的机器人 */
export const listSharedBotIds = (userId: string): Promise<string[]> =>
  db.query<{ bot_id: string }>('SELECT bot_id FROM bot_members WHERE user_id = ? ORDER BY joined_at', [userId]).then(
    (rows) => rows.map((r) => r.bot_id),
    () => [],
  );

export async function listMembers(botId: string): Promise<Member[]> {
  const rows = await db.query<{ id: string; name: string | null; email: string | null }>(
    'SELECT u.id, u.name, u.email FROM bot_members m JOIN users u ON u.id = m.user_id WHERE m.bot_id = ? ORDER BY m.joined_at',
    [botId],
  );
  return rows.map((r) => ({ id: r.id, name: nameOf(r) }));
}

/** 能接待的所有人，主人在最前 */
export async function listTeam(bot: { id: string; ownerId?: string }): Promise<Member[]> {
  const members = await listMembers(bot.id);
  if (members.length === 0 || !bot.ownerId) return [];
  const owner = await db.queryOne<{ id: string; name: string | null; email: string | null }>('SELECT id, name, email FROM users WHERE id = ?', [bot.ownerId]);
  return owner ? [{ id: owner.id, name: nameOf(owner) }, ...members] : members;
}

/** 换一条新的邀请链接，原来那条马上失效 */
export async function createInvite(botId: string): Promise<{ token: string; expiresAt: number }> {
  const token = randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + INVITE_MS;
  await db.execute('REPLACE INTO bot_invites (bot_id, token_hash, expires_at) VALUES (?, ?, ?)', [botId, hashOf(token), expiresAt]);
  return { token, expiresAt };
}

export const getInviteExpiry = async (botId: string): Promise<number | null> => {
  const row = await db.queryOne<{ expires_at: number }>('SELECT expires_at FROM bot_invites WHERE bot_id = ? AND expires_at > ?', [botId, Date.now()]);
  return row ? Number(row.expires_at) : null;
};

export const cancelInvite = (botId: string) => db.execute('DELETE FROM bot_invites WHERE bot_id = ?', [botId]);

/** 链接是哪个机器人的；失效了返回 null */
export async function findInvite(token: string): Promise<string | null> {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const row = await db.queryOne<{ bot_id: string }>('SELECT bot_id FROM bot_invites WHERE token_hash = ? AND expires_at > ?', [hashOf(token), Date.now()]).catch(() => null);
  return row?.bot_id ?? null;
}

/** 人满了返回 false */
export async function addMember(botId: string, userId: string): Promise<boolean> {
  const members = await listMembers(botId);
  if (members.some((m) => m.id === userId)) return true;
  if (members.length >= MAX_MEMBERS) return false;
  await db.execute('REPLACE INTO bot_members (bot_id, user_id, joined_at) VALUES (?, ?, ?)', [botId, userId, Date.now()]);
  return true;
}

export async function removeMember(botId: string, userId: string): Promise<void> {
  await db.execute('DELETE FROM bot_members WHERE bot_id = ? AND user_id = ?', [botId, userId]);
  await db.execute('DELETE FROM chat_assignees WHERE bot_id = ? AND user_id = ?', [botId, userId]);
}

/** 会话由谁在跟，键是 contact:编号 */
export async function listAssignees(botId: string): Promise<Map<string, string>> {
  const rows = await db.query<{ peer_type: string; peer_id: string; user_id: string }>('SELECT peer_type, peer_id, user_id FROM chat_assignees WHERE bot_id = ?', [botId]);
  return new Map(rows.map((r) => [`${r.peer_type}:${r.peer_id}`, r.user_id]));
}

export async function assignChat(botId: string, peer: ChatPeer, userId: string | null): Promise<void> {
  if (userId) await db.execute('REPLACE INTO chat_assignees (bot_id, peer_type, peer_id, user_id) VALUES (?, ?, ?, ?)', [botId, peer.peerType, peer.peerId, userId]);
  else await db.execute('DELETE FROM chat_assignees WHERE bot_id = ? AND peer_type = ? AND peer_id = ?', [botId, peer.peerType, peer.peerId]);
}

/** 回了客人或点了“我来回复”，还没有人跟的就归这个人。没有同事的机器人不用记 */
export async function claimChat(bot: { id: string; ownerId?: string }, peer: ChatPeer, userId: string): Promise<void> {
  try {
    const team = await listTeam(bot);
    if (!team.some((m) => m.id === userId)) return;
    const now = (await listAssignees(bot.id)).get(`${peer.peerType}:${peer.peerId}`);
    if (!now || !team.some((m) => m.id === now)) await assignChat(bot.id, peer, userId);
  } catch (e) {
    console.warn('[members] claim failed', e);
  }
}

/** 处理完了，不再归谁 */
export const releaseChat = (botId: string, peer: ChatPeer) => assignChat(botId, peer, null).catch((e) => console.warn('[members] release failed', e));
