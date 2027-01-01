import { randomBytes, randomInt } from 'node:crypto';
import { db } from '@/lib/data-layer';
import { allowLinkTry } from '@/lib/security/rate-limit';
import { digest, open, seal } from './seal';

/**
 * 把平台账号和网站上的主人对上：网页给一个码，他在聊天里发来，网页再显示是谁发的，由主人点“是我”。
 * 码被猜中也没关系，真正的关口是最后那一下。
 */

const LIFE_MS = 10 * 60_000;
const START = 'me_';
const sealOf = (botId: string) => `link:${botId}`;
const hashOf = (botId: string, code: string) => digest('link', botId, code);

export type Link = { botId: string; ownerId: string; expiresAt: number; peer: { id: string; name: string } | null; confirmedAt: number | null };

const toLink = (row: Record<string, unknown>): Link => ({
  botId: String(row.bot_id),
  ownerId: String(row.owner_id),
  expiresAt: Number(row.expires_at),
  peer: row.peer_id == null ? null : { id: String(row.peer_id), name: open(row.peer_name_enc, sealOf(String(row.bot_id))) ?? '' },
  confirmedAt: row.confirmed_at == null ? null : Number(row.confirmed_at),
});

/** 换一个新的码，旧的马上失效。Telegram 放在链接里，其他平台发 8 位数字 */
export async function newLink(botId: string, ownerId: string, platform: string): Promise<{ code: string; expiresAt: number }> {
  const code = platform === 'telegram' ? START + randomBytes(16).toString('base64url') : String(randomInt(1e8)).padStart(8, '0');
  const expiresAt = Date.now() + LIFE_MS;
  await db.execute('REPLACE INTO assistant_links (bot_id, owner_id, code_hash, expires_at, peer_id, peer_name_enc, confirmed_at) VALUES (?, ?, ?, ?, NULL, NULL, NULL)', [botId, ownerId, hashOf(botId, code), expiresAt]);
  return { code, expiresAt };
}

/** 还没过期的 */
export async function getLink(botId: string): Promise<Link | null> {
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM assistant_links WHERE bot_id = ? AND expires_at > ?', [botId, Date.now()]);
  return row && toLink(row);
}

/** 像不像一个码。start 只可能是从页面的链接来的；digits 也可能是订单号 */
export function codeIn(text: string): { code: string; kind: 'start' | 'digits' } | null {
  const start = /^\/start(?:@\w+)?\s+(me_[\w-]{10,40})\s*$/.exec(text);
  if (start) return { code: start[1], kind: 'start' };
  const digits = text.normalize('NFKC').replace(/[\s-]/g, '');
  return /^\d{8}$/.test(digits) ? { code: digits, kind: 'digits' } : null;
}

/** 记下是谁发来的。第一个发对的算，同一个人再发一遍也算对 */
export async function claimLink(botId: string, code: string, peer: { id: string; name: string }): Promise<boolean> {
  if (!(await getLink(botId)) || !(await allowLinkTry(botId, peer.id))) return false;
  const hash = hashOf(botId, code);
  await db.execute('UPDATE assistant_links SET peer_id = ?, peer_name_enc = ? WHERE bot_id = ? AND code_hash = ? AND expires_at > ? AND peer_id IS NULL AND confirmed_at IS NULL', [peer.id, seal(peer.name, sealOf(botId)), botId, hash, Date.now()]);
  return (await db.queryOne('SELECT bot_id FROM assistant_links WHERE bot_id = ? AND code_hash = ? AND peer_id = ?', [botId, hash, peer.id])) !== null;
}

/** 主人点了“是我”。peerId 是他在页面上看到的那个；中间换了人就不算 */
export async function confirmLink(botId: string, ownerId: string, peerId: string): Promise<Link | null> {
  const { changes } = await db.execute('UPDATE assistant_links SET confirmed_at = ? WHERE bot_id = ? AND owner_id = ? AND peer_id = ? AND expires_at > ?', [Date.now(), botId, ownerId, peerId, Date.now()]);
  return changes ? getLink(botId) : null;
}

export const dropLink = (botId: string) => db.execute('DELETE FROM assistant_links WHERE bot_id = ?', [botId]);
