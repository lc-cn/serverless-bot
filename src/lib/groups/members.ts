import { db, getKvRedis } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { chatCacheKey, senderOf } from '@/lib/persistence/chat-store';
import { dropEventLogs } from '@/lib/kv/kv-logs';
import { peersOf } from './communities';

/** 群成员的违规次数和主人给他的设置。只在进群、违规、设为信任、退出总结时才写，不是每条消息都写 */

/** 一分钟内连着违规只算一次 */
const STRIKE_GAP_MS = 60_000;
/** 这么久没再违规，次数从头算 */
const STRIKES_FADE_MS = 30 * 24 * 60 * 60 * 1000;

export type GroupMember = { userId: string; name: string | null; joinedAt: number | null; strikes: number; lastStrikeAt: number | null; trusted: boolean; noSummary: boolean };
type Who = { botId: string; communityId: string; userId: string; name?: string };

const KEY = 'bot_id = ? AND community_id = ? AND user_id = ?';
const keyOf = ({ botId, communityId, userId }: Who) => [botId, communityId, userId];

function toMember(r: Record<string, unknown>): GroupMember {
  const lastStrikeAt = r.last_strike_at == null ? null : Number(r.last_strike_at);
  return {
    userId: String(r.user_id),
    name: r.name == null ? null : String(r.name),
    joinedAt: r.joined_at == null ? null : Number(r.joined_at),
    strikes: lastStrikeAt !== null && lastStrikeAt < Date.now() - STRIKES_FADE_MS ? 0 : Number(r.strikes),
    lastStrikeAt,
    trusted: Number(r.trusted) > 0,
    noSummary: Number(r.no_summary) > 0,
  };
}

export async function getGroupMember(who: Who): Promise<GroupMember | null> {
  const row = await db.queryOne(`SELECT * FROM community_members WHERE ${KEY}`, keyOf(who));
  return row && toMember(row);
}

export const listTrusted = async (botId: string, communityId: string): Promise<GroupMember[]> =>
  (await db.query('SELECT * FROM community_members WHERE bot_id = ? AND community_id = ? AND trusted = 1 ORDER BY name', [botId, communityId])).map(toMember);

/**
 * 谁的话到什么时候为止不能总结。no_summary 是 1：说了“不总结我”，一直不能；
 * 是负数：那一秒说了“可以总结我”，在那以前说的还是不能；是 0：都可以。
 */
export const listNoSummary = async (botId: string, communityId: string): Promise<Map<string, number>> =>
  new Map(
    (await db.query<{ user_id: string; no_summary: number }>('SELECT user_id, no_summary FROM community_members WHERE bot_id = ? AND community_id = ? AND no_summary <> 0', [botId, communityId])).map((r) => [
      r.user_id,
      Number(r.no_summary) > 0 ? Infinity : -Number(r.no_summary) * 1000,
    ]),
  );

async function ensure(who: Who): Promise<void> {
  const name = who.name?.slice(0, 200) ?? null;
  await db.execute(`${getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE'} INTO community_members (bot_id, community_id, user_id, name) VALUES (?, ?, ?, ?)`, [...keyOf(who), name]);
  if (name) await db.execute(`UPDATE community_members SET name = ? WHERE ${KEY}`, [name, ...keyOf(who)]);
}

/** 有人进群。退群重进不清掉以前的次数 */
export async function noteJoined(who: Who, at: number): Promise<void> {
  await ensure(who);
  await db.execute(`UPDATE community_members SET joined_at = ? WHERE ${KEY}`, [at, ...keyOf(who)]);
}

/** 记一次违规。counted 为 false 是离上次不到一分钟，次数没变；中间再犯也不推后这一分钟 */
export async function addStrike(who: Who, now = Date.now()): Promise<{ counted: boolean; strikes: number }> {
  await ensure(who);
  // 先算次数再改时间：MySQL 从左到右赋值，反过来会用到新的时间
  const { changes } = await db.execute(
    `UPDATE community_members SET strikes = CASE WHEN last_strike_at IS NULL OR last_strike_at < ? THEN 1 ELSE strikes + 1 END, last_strike_at = ?
     WHERE ${KEY} AND (last_strike_at IS NULL OR last_strike_at < ?)`,
    [now - STRIKES_FADE_MS, now, ...keyOf(who), now - STRIKE_GAP_MS],
  );
  return { counted: changes > 0, strikes: (await getGroupMember(who))?.strikes ?? 0 };
}

/** 弄错了，扣回一次 */
export const takeBackStrike = (who: Who) => db.execute(`UPDATE community_members SET strikes = strikes - 1 WHERE ${KEY} AND strikes > 0`, keyOf(who));

/** 信任的人不检查违规 */
export async function setTrusted(who: Who, on: boolean): Promise<void> {
  await ensure(who);
  await db.execute(`UPDATE community_members SET trusted = ? WHERE ${KEY}`, [on ? 1 : 0, ...keyOf(who)]);
}

/** 他说了“不总结我”，或又愿意了 */
export async function setNoSummary(who: Who, on: boolean): Promise<void> {
  await ensure(who);
  await db.execute(`UPDATE community_members SET no_summary = ? WHERE ${KEY}`, [on ? 1 : -Math.ceil(Date.now() / 1000), ...keyOf(who)]);
}

/** 私聊过的、主人记过资料或标签的是客户，名字要留着 */
const NOT_CUSTOMER = `peer_id NOT IN (SELECT peer_id FROM messages WHERE bot_id = ? AND peer_type = 'contact')
  AND peer_id NOT IN (SELECT peer_id FROM customer_profiles WHERE bot_id = ?) AND peer_id NOT IN (SELECT peer_id FROM customer_tags WHERE bot_id = ?)`;

const FOUND_MAX = 20;

/** 按名字或编号找群成员，主人要删某个人的数据、信任某个人时用。只找得到机器人记下过的人 */
export async function findMembers(bot: { id: string; platform: string }, communityId: string, query: string): Promise<{ userId: string; name: string }[]> {
  const want = query.trim().toLowerCase();
  if (!want) return [];
  const found = new Map<string, string>();
  const see = (userId: string, name: string | null | undefined) => {
    if (found.size < FOUND_MAX && !found.has(userId) && (userId.toLowerCase() === want || name?.toLowerCase().includes(want))) found.set(userId, name || userId);
  };
  const noted = await db.query<{ user_id: string; name: string | null }>('SELECT user_id, name FROM community_members WHERE bot_id = ? AND community_id = ?', [bot.id, communityId]);
  for (const r of noted) see(r.user_id, r.name);
  for (const peerId of await peersOf(bot, communityId)) {
    if (found.size >= FOUND_MAX) break;
    const said = await db.query<{ raw_data: string }>("SELECT DISTINCT raw_data FROM messages WHERE bot_id = ? AND peer_type = 'group' AND peer_id = ? AND role = 'user' AND raw_data IS NOT NULL", [bot.id, peerId]);
    for (const { raw_data } of said) {
      const { uid, from } = senderOf(raw_data);
      if (uid) see(uid, from);
    }
  }
  return [...found].map(([userId, name]) => ({ userId, name }));
}

/** 一个群里没私聊过机器人的人，名字和头像也删掉。还在别的群里的，下次说话会再记下 */
export async function deleteContactsOf(bot: { id: string; platform: string }, communityId: string): Promise<void> {
  const ids = new Set((await db.query<{ user_id: string }>('SELECT user_id FROM community_members WHERE bot_id = ? AND community_id = ?', [bot.id, communityId])).map((r) => r.user_id));
  for (const peerId of await peersOf(bot, communityId)) {
    const said = await db.query<{ raw_data: string }>("SELECT DISTINCT raw_data FROM messages WHERE bot_id = ? AND peer_type = 'group' AND peer_id = ? AND role = 'user' AND raw_data IS NOT NULL", [bot.id, peerId]);
    for (const { raw_data } of said) {
      const { uid } = senderOf(raw_data);
      if (uid) ids.add(uid);
    }
  }
  const all = [...ids];
  for (let i = 0; i < all.length; i += BATCH) {
    const some = all.slice(i, i + BATCH);
    await db.execute(
      `DELETE FROM contacts WHERE bot_id = ? AND peer_id IN (${some.map(() => '?').join(', ')}) AND ${NOT_CUSTOMER}`,
      [bot.id, ...some, bot.id, bot.id, bot.id],
    );
  }
}

const BATCH = 200;

/** 应成员的要求删掉他在这个群里的数据。他说过的“不总结我”要留着，不然删完又开始总结他 */
export async function deleteMemberData(bot: { id: string; platform: string }, communityId: string, userId: string): Promise<void> {
  const who = [bot.id, communityId, userId];
  await db.execute(`DELETE FROM community_actions WHERE ${KEY}`, who);
  await db.execute(`UPDATE community_members SET name = NULL, joined_at = NULL, strikes = 0, last_strike_at = NULL, trusted = 0 WHERE ${KEY}`, who);
  await db.execute(`DELETE FROM community_members WHERE ${KEY} AND no_summary <= 0`, who);
  // 没私聊过机器人的，名字和头像也不留
  await db.execute(
    `DELETE FROM contacts WHERE bot_id = ? AND peer_id = ? AND ${NOT_CUSTOMER}`,
    [bot.id, userId, bot.id, bot.id, bot.id],
  );
  // 小结里分不出哪句是谁说的，整个删掉。state 只记总结到了哪里，没有聊天内容，删了会在群里把说明再发一遍
  await db.execute("DELETE FROM community_summaries WHERE bot_id = ? AND community_id = ? AND day <> 'state'", [bot.id, communityId]);
  for (const peerId of await peersOf(bot, communityId)) {
    // 编号里的 _ 在 LIKE 里能代表任何字，所以查出来再核对一遍
    const rows = await db.query<{ id: string; raw_data: string }>("SELECT id, raw_data FROM messages WHERE bot_id = ? AND peer_type = 'group' AND peer_id = ? AND role = 'user' AND raw_data LIKE ?", [bot.id, peerId, `%"uid":${JSON.stringify(userId)}%`]);
    const ids = rows.filter((r) => senderOf(r.raw_data).uid === userId).map((r) => r.id);
    for (let i = 0; i < ids.length; i += BATCH) {
      const some = ids.slice(i, i + BATCH);
      await db.execute(`DELETE FROM messages WHERE id IN (${some.map(() => '?').join(', ')})`, some);
    }
    await getKvRedis().del(chatCacheKey(bot.platform, bot.id, 'group', peerId));
  }
  // 运行记录里也有他说的话
  const peers = new Set(await peersOf(bot, communityId));
  await dropEventLogs(bot.platform, bot.id, (x) => x.sender?.userId === userId && Boolean(x.groupId && peers.has(String(x.groupId))));
}
