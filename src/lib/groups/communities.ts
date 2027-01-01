import type { Bot } from '@/core/bot';
import { db, getKvRedis } from '@/lib/data-layer';
import { rewriteEventLogs } from '@/lib/kv/kv-logs';
import { chatCacheKey } from '@/lib/persistence/chat-store';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { canModerate } from '@/lib/bots/platform-abilities';
import { inBackground } from '@/lib/shared/in-background';
import type { BotEvent, GroupAccess, MessageEvent, NoticeEvent } from '@/types';
import { noteHears, recheckAccess } from './access';
import { noteMissing, tablesMissing } from './missing-tables';
import { rememberHome } from './homes';
import { communityIdOf } from './ids';

/** 机器人在哪些群里，由收到的事件记下。Discord 的一个服务器算一个群，里面的频道另外记 */

export type Community = {
  id: string;
  name: string;
  active: boolean;
  access: GroupAccess | null;
  accessAt: number | null;
  /** 清理违规从什么时候开始试运行；liveAt 有值是主人已经点了正式开始 */
  trialSince: number | null;
  liveAt: number | null;
  notifiedAt: number | null;
};

const insertOrSkip = () => (getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE');
const numberOr = (x: unknown) => (x == null ? null : Number(x));
const COLUMNS = 'community_id, name, active, access_json, access_at, trial_since, live_at, notified_at';

function toCommunity(r: Record<string, unknown>): Community {
  return {
    id: String(r.community_id),
    name: String(r.name),
    active: Number(r.active) > 0,
    access: r.access_json ? (JSON.parse(String(r.access_json)) as GroupAccess) : null,
    accessAt: numberOr(r.access_at),
    trialSince: numberOr(r.trial_since),
    liveAt: numberOr(r.live_at),
    notifiedAt: numberOr(r.notified_at),
  };
}

/** 现在在的群 */
export async function listCommunities(botId: string): Promise<Community[]> {
  return (await db.query(`SELECT ${COLUMNS} FROM communities WHERE bot_id = ? AND active = 1 ORDER BY created_at, community_id`, [botId])).map(toCommunity);
}

export async function getCommunity(botId: string, id: string): Promise<Community | null> {
  const row = await db.queryOne(`SELECT ${COLUMNS} FROM communities WHERE bot_id = ? AND community_id = ?`, [botId, id]);
  return row && toCommunity(row);
}

export const listChannels = (botId: string, communityId: string): Promise<{ id: string; name: string }[]> =>
  db.query('SELECT channel_id AS id, name FROM community_channels WHERE bot_id = ? AND community_id = ? ORDER BY name', [botId, communityId]);

/** 机器人见过的全部频道，页面上用 */
export const listAllChannels = (botId: string): Promise<{ id: string; name: string; communityId: string }[]> =>
  db.query('SELECT channel_id AS id, name, community_id AS communityId FROM community_channels WHERE bot_id = ? ORDER BY name', [botId]);

/** 这个群的聊天记录存在哪些会话下：Discord 是它的每个频道，别的平台就是群自己 */
export async function peersOf(bot: { id: string; platform: string }, communityId: string): Promise<string[]> {
  return bot.platform === 'discord' ? (await listChannels(bot.id, communityId)).map((c) => c.id) : [communityId];
}

/** 刚记过的不用每条消息都写库 */
const KNOWN_MS = 10 * 60_000;
const MAX_KNOWN = 20_000;
const known = new Map<string, { name: string; at: number }>();
const isKnown = (key: string, name: string) => {
  const old = known.get(key);
  return Boolean(old && old.name === name && Date.now() - old.at < KNOWN_MS);
};
const remember = (key: string, name: string) => {
  if (known.size >= MAX_KNOWN) known.clear();
  known.set(key, { name, at: Date.now() });
};
const communityKey = (botId: string, id: string) => `${botId}\n${id}`;
const hearsKey = (botId: string, id: string) => `${botId}\n!${id}`;
const channelKey = (botId: string, id: string) => `${botId}\n#${id}`;
async function noteIn(botId: string, id: string, name: string | undefined, at: number): Promise<void> {
  const key = communityKey(botId, id);
  if (isKnown(key, name ?? known.get(key)?.name ?? '')) return;
  await db.execute(`${insertOrSkip()} INTO communities (bot_id, community_id, name, active, trial_since, created_at) VALUES (?, ?, ?, 1, ?, ?)`, [botId, id, (name ?? '').slice(0, 200), Date.now(), Date.now()]);
  // 移出之后才到的旧消息，不能当成又回到了群里
  await db.execute('UPDATE communities SET active = 1, left_at = NULL WHERE bot_id = ? AND community_id = ? AND active = 0 AND left_at < ?', [botId, id, at]);
  if (name) await db.execute('UPDATE communities SET name = ? WHERE bot_id = ? AND community_id = ? AND name <> ?', [name.slice(0, 200), botId, id, name.slice(0, 200)]);
  remember(key, name ?? '');
}

async function noteChannel(botId: string, channelId: string, communityId: string, name: string): Promise<void> {
  const key = channelKey(botId, channelId);
  rememberHome(botId, channelId, communityId);
  if (isKnown(key, name)) return;
  await db.execute('REPLACE INTO community_channels (bot_id, channel_id, community_id, name) VALUES (?, ?, ?, ?)', [botId, channelId, communityId, name.slice(0, 200)]);
  remember(key, name);
}

/** 机器人离开了这个群；过后 purge.ts 会删掉它的数据 */
export async function noteLeft(botId: string, id: string, at = Date.now()): Promise<void> {
  known.delete(communityKey(botId, id));
  known.delete(hearsKey(botId, id));
  await db.execute('UPDATE communities SET access_json = NULL, active = 0, left_at = ? WHERE bot_id = ? AND community_id = ? AND active = 1', [at, botId, id]);
}

/** Telegram 的普通群升级成超级群时换了编号，设置、记录和聊天都跟着走。新编号的消息可能先到，所以那边可能已经有几行 */
async function move(bot: Bot, from: string, to: string): Promise<void> {
  const ids = [bot.id, from];
  known.delete(communityKey(bot.id, from));
  const old = await db.queryOne<Record<string, unknown>>('SELECT * FROM communities WHERE bot_id = ? AND community_id = ?', ids);
  if (old) {
    await db.execute(`${insertOrSkip()} INTO communities (bot_id, community_id, name, active, created_at) VALUES (?, ?, ?, 1, ?)`, [bot.id, to, String(old.name), Number(old.created_at)]);
    // 已经正式开始的不能退回试运行
    await db.execute('UPDATE communities SET trial_since = ?, live_at = COALESCE(live_at, ?), notified_at = COALESCE(notified_at, ?) WHERE bot_id = ? AND community_id = ?', [
      old.trial_since ?? null, old.live_at ?? null, old.notified_at ?? null, bot.id, to,
    ] as (string | number | null)[]);
  }
  const members = await db.query<{ user_id: string; strikes: number; last_strike_at: number | null; trusted: number; no_summary: number }>(
    'SELECT user_id, strikes, last_strike_at, trusted, no_summary FROM community_members WHERE bot_id = ? AND community_id = ? AND user_id IN (SELECT user_id FROM community_members WHERE bot_id = ? AND community_id = ?)',
    [...ids, bot.id, to],
  );
  for (const m of members) {
    await db.execute(
      `UPDATE community_members SET strikes = strikes + ?, last_strike_at = COALESCE(last_strike_at, ?), trusted = CASE WHEN ? > 0 THEN 1 ELSE trusted END, no_summary = CASE WHEN ? > 0 OR no_summary > 0 THEN 1 WHEN ? < no_summary THEN ? ELSE no_summary END
       WHERE bot_id = ? AND community_id = ? AND user_id = ?`,
      [m.strikes, m.last_strike_at, m.trusted, m.no_summary, m.no_summary, m.no_summary, bot.id, to, m.user_id],
    );
  }
  const ignore = getSqlDialect() === 'mysql' ? 'IGNORE' : 'OR IGNORE';
  await db.execute(`UPDATE ${ignore} community_summaries SET channel_id = ? WHERE bot_id = ? AND channel_id = ?`, [to, ...ids]);
  // 新群的消息编号从头开始，旧记录的编号不改会把新消息当成处理过了
  const oldId = getSqlDialect() === 'mysql' ? "CONCAT('old:', message_id)" : "'old:' || message_id";
  await db.execute(`UPDATE community_actions SET message_id = ${oldId} WHERE bot_id = ? AND community_id = ?`, ids);
  for (const table of ['community_settings', 'community_members', 'community_actions', 'community_summaries']) {
    await db.execute(`UPDATE ${ignore} ${table} SET community_id = ? WHERE bot_id = ? AND community_id = ?`, [to, ...ids]);
    // 搬不动的是新编号下已经有了的
    await db.execute(`DELETE FROM ${table} WHERE bot_id = ? AND community_id = ?`, ids);
  }
  // 不一起搬的话，以后按群删除、到期清理都找不到这些消息
  await db.execute("UPDATE messages SET peer_id = ? WHERE bot_id = ? AND peer_type = 'group' AND peer_id = ?", [to, ...ids]);
  await getKvRedis().del(chatCacheKey(bot.platform, bot.id, 'group', from), chatCacheKey(bot.platform, bot.id, 'group', to));
  await rewriteEventLogs(bot.platform, bot.id, (x) => (String(x.groupId) === from ? { ...x, groupId: to } : x));
  await db.execute('DELETE FROM communities WHERE bot_id = ? AND community_id = ?', ids);
}

/** 收到每个事件时调用。这里出错不影响回答 */
export async function noteCommunity(bot: Bot, event: BotEvent): Promise<void> {
  if (!canModerate(bot.platform) || event.type === 'request' || tablesMissing()) return;
  const id = communityIdOf(event);
  if (!id) return;
  try {
    const status = event.type === 'notice' ? event.ownStatus : undefined;
    if (typeof status === 'object') return await move(bot, id, status.movedTo);
    if (status === 'removed') return await noteLeft(bot.id, id, event.timestamp);
    // 离开又回来的，要重新记
    if (status) known.delete(communityKey(bot.id, id));
    const { guildName, groupName, groupId } = event as MessageEvent & NoticeEvent;
    const discord = bot.platform === 'discord';
    await noteIn(bot.id, id, discord ? guildName : groupName, event.timestamp);
    if (discord && groupId && event.type === 'message') await noteChannel(bot.id, groupId, id, groupName ?? groupId);
    if (bot.platform === 'qq') {
      // 群主打开了“接收全部消息”才有 GROUP_MESSAGE_CREATE，只 @ 机器人的是另一种
      const { t } = (event.raw ?? {}) as { t?: string };
      const key = hearsKey(bot.id, id);
      if (t === 'GROUP_MESSAGE_CREATE' && !isKnown(key, '')) {
        remember(key, '');
        // 正在查权限时要等它查完，不耽误回答
        inBackground(noteHears(bot.id, id, true).catch((e) => (known.delete(key), console.warn('[groups] note hears failed', String(e).slice(0, 200)))));
      } else if (t === 'GROUP_BOT_RECV_SCOPE_CHANGE') {
        known.delete(key);
        inBackground(noteHears(bot.id, id, false).catch((e) => console.warn('[groups] note hears failed', String(e).slice(0, 200))));
      }
    }
    if (status) inBackground(recheckAccess(bot, id).catch((e) => console.warn('[groups] check access failed', e)));
  } catch (e) {
    if (!noteMissing(e)) console.warn('[groups] note community failed', { botId: bot.id }, String(e).slice(0, 200));
  }
}

/** 重新打开清理违规时，还没正式开始的从头试运行；不写是哪个群时都算。新加的群从加入时算起，见 noteIn */
export const startTrials = (botId: string, id?: string) =>
  db.execute(`UPDATE communities SET trial_since = ?, notified_at = NULL WHERE bot_id = ? AND live_at IS NULL${id ? ' AND community_id = ?' : ''}`, [Date.now(), botId, ...(id ? [id] : [])]);

/** 主人点了“正式开始”，或者退回试运行 */
export const setLive = (botId: string, id: string, live: boolean) =>
  live
    ? db.execute('UPDATE communities SET live_at = ? WHERE bot_id = ? AND community_id = ? AND live_at IS NULL', [Date.now(), botId, id])
    : db.execute('UPDATE communities SET live_at = NULL, notified_at = NULL, trial_since = ? WHERE bot_id = ? AND community_id = ?', [Date.now(), botId, id]);

/** 占住“告诉主人可以正式开始了”这件事，只有第一个返回 true */
export const claimTrialNotice = async (botId: string, id: string) =>
  (await db.execute('UPDATE communities SET notified_at = ? WHERE bot_id = ? AND community_id = ? AND notified_at IS NULL', [Date.now(), botId, id])).changes > 0;
