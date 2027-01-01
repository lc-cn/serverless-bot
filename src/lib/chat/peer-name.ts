import { db } from '@/lib/data-layer';
import { personalAccounts, splitPeer } from '@/adapters/telegram/personal-accounts';
import { listCallNames, listRemarks } from '@/lib/customers/profile';
import { apiMessage } from '@/lib/i18n/api-message';
import type { PeerType } from '@/lib/persistence/chat-store';
import { tailOf } from './peer-tail';

export type Peer = {
  type: PeerType;
  id: string;
  /** 已经知道的名字，库里没有时用 */
  name?: string;
};
export type PeerLook = {
  /** 页面上显示的名字。只给主人看，不放进发给对方的话里 */
  name: string;
  /** 平台没给名字，name 是“微信用户 · 末四位”这样的 */
  unnamed: boolean;
  /** 平台给的名字，没有时为空。可以放进发给对方的话里 */
  nick: string;
  /** 平台给的头像地址；页面不直接用，经 /api/chat/avatar 取 */
  avatar: string | null;
};

const NAMED = ['telegram', 'discord', 'qq', 'wechat_mp', 'line', 'web'];
const MAX_IDS = 200;
export const keyOfPeer = (peer: Peer) => `${peer.type}:${peer.id}`;

type Row = { id: string; name: string | null; avatar: string | null };

/** 取会话里的人和群怎么显示：主人起的备注名，其次平台给的名字，没有时用“微信用户 · 末四位” */
export async function lookOfPeers(bot: { id: string; platform: string }, peers: Peer[], locale?: string): Promise<Map<string, PeerLook>> {
  const saved = new Map<string, Row>();
  const load = async (type: PeerType, table: string, column: string) => {
    const ids = [...new Set(peers.filter((p) => p.type === type).map((p) => p.id))];
    for (let i = 0; i < ids.length; i += MAX_IDS) {
      const some = ids.slice(i, i + MAX_IDS);
      const rows = await db.query<Row>(
        `SELECT ${column} AS id, name, avatar FROM ${table} WHERE platform = ? AND bot_id = ? AND ${column} IN (${some.map(() => '?').join(', ')})`,
        [bot.platform, bot.id, ...some],
      );
      for (const row of rows) saved.set(keyOfPeer({ type, id: row.id }), row);
    }
  };
  const [remarks] = await Promise.all([listRemarks(bot.id), Promise.all([load('contact', 'contacts', 'peer_id'), load('group', '`groups`', 'group_id')]).catch((e) => console.warn('[Chat] load names failed', e))]);
  // 网页访客没有名字，留了称呼就用称呼
  const called = bot.platform === 'web' ? await listCallNames(bot.id) : null;
  // 同一个人可以既找机器人、又找主人本人，要看得出是哪个聊天
  const accounts = bot.platform === 'telegram' && peers.some((p) => splitPeer(p.id).accountId) ? await personalAccounts(bot.id).catch(() => []) : [];
  const platform = NAMED.includes(bot.platform) ? bot.platform : 'other';
  const looks = new Map<string, PeerLook>();
  for (const peer of peers) {
    const row = saved.get(keyOfPeer(peer));
    const remark = peer.type === 'contact' ? remarks.get(peer.id) : undefined;
    const nick = [row?.name, peer.name].find((x) => x && x !== peer.id);
    const name = remark || nick || (peer.type === 'contact' ? called?.get(peer.id) : undefined);
    const { accountId } = bot.platform === 'telegram' ? splitPeer(peer.id) : {};
    const to = accountId ? ` → ${accounts.find((a) => a.id === accountId)?.name ?? accountId}` : '';
    looks.set(keyOfPeer(peer), {
      name: (name ?? (await apiMessage(`unnamed.${peer.type}.${platform}`, { tail: tailOf(peer.id) }, locale))) + to,
      unnamed: !name,
      nick: nick ?? '',
      avatar: row?.avatar || null,
    });
  }
  return looks;
}

/** 平台给的名字，没有时为空。发给对方的话里只用这个，不用页面上的代称 */
export async function platformName(bot: { id: string; platform: string }, userId: string): Promise<string> {
  const [row] = await db.query<{ name: string | null }>('SELECT name FROM contacts WHERE platform = ? AND bot_id = ? AND peer_id = ?', [bot.platform, bot.id, userId]);
  return row?.name && row.name !== userId ? row.name : '';
}

/** 群名，不知道时为空 */
export async function platformNameOfGroup(bot: { id: string; platform: string }, groupId: string): Promise<string> {
  const [row] = await db.query<{ name: string | null }>('SELECT name FROM `groups` WHERE platform = ? AND bot_id = ? AND group_id = ?', [bot.platform, bot.id, groupId]);
  return row?.name && row.name !== groupId ? row.name : '';
}

/** 页面取头像用的地址；知道没有头像时返回 null。Telegram 的消息里不带头像，要问了才知道 */
export function avatarUrl(bot: { id: string; platform: string }, peer: Peer, saved: string | null): string | null {
  if (!saved && bot.platform !== 'telegram') return null;
  const query = new URLSearchParams({ bot_id: bot.id, peer_type: peer.type, peer_id: peer.id });
  // 换了头像就换地址，不用旧的缓存
  if (saved) query.set('v', saved.slice(-24));
  return `/api/chat/avatar?${query}`;
}
