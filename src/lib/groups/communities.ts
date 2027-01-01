import type { Bot } from '@/core/bot';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { canModerate } from '@/lib/bots/platform-abilities';
import { inBackground } from '@/lib/shared/in-background';
import type { BotEvent, GroupAccess, MessageEvent, NoticeEvent } from '@/types';
import { recheckAccess } from './access';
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
const channelKey = (botId: string, id: string) => `${botId}\n#${id}`;
async function noteIn(botId: string, id: string, name: string | undefined, at: number): Promise<void> {
  const key = communityKey(botId, id);
  if (isKnown(key, name ?? known.get(key)?.name ?? '')) return;
  await db.execute(`${insertOrSkip()} INTO communities (bot_id, community_id, name, active, created_at) VALUES (?, ?, ?, 1, ?)`, [botId, id, (name ?? '').slice(0, 200), Date.now()]);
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
  await db.execute('UPDATE communities SET active = 0, left_at = ? WHERE bot_id = ? AND community_id = ? AND active = 1', [at, botId, id]);
}

/** Telegram 的普通群升级成超级群时换了编号，设置和记录跟着走 */
async function move(botId: string, from: string, to: string): Promise<void> {
  known.delete(communityKey(botId, from));
  for (const table of ['communities', 'community_settings', 'community_members', 'community_actions', 'community_summaries']) {
    // 新编号下已经有了的，以新的为准
    await db.execute(`UPDATE ${getSqlDialect() === 'mysql' ? 'IGNORE' : 'OR IGNORE'} ${table} SET community_id = ? WHERE bot_id = ? AND community_id = ?`, [to, botId, from]);
  }
  await db.execute('UPDATE community_summaries SET channel_id = ? WHERE bot_id = ? AND channel_id = ?', [to, botId, from]);
  await db.execute('DELETE FROM communities WHERE bot_id = ? AND community_id = ?', [botId, from]);
}

/** 收到每个事件时调用。这里出错不影响回答 */
export async function noteCommunity(bot: Bot, event: BotEvent): Promise<void> {
  if (!canModerate(bot.platform) || event.type === 'request') return;
  const id = communityIdOf(event);
  if (!id) return;
  try {
    const status = event.type === 'notice' ? event.ownStatus : undefined;
    if (typeof status === 'object') return await move(bot.id, id, status.movedTo);
    if (status === 'removed') return await noteLeft(bot.id, id, event.timestamp);
    // 离开又回来的，要重新记
    if (status) known.delete(communityKey(bot.id, id));
    const { guildName, groupName, groupId } = event as MessageEvent & NoticeEvent;
    const discord = bot.platform === 'discord';
    await noteIn(bot.id, id, discord ? guildName : groupName, event.timestamp);
    if (discord && groupId && event.type === 'message') await noteChannel(bot.id, groupId, id, groupName ?? groupId);
    if (status) inBackground(recheckAccess(bot, id).catch((e) => console.warn('[groups] check access failed', e)));
  } catch (e) {
    console.warn('[groups] note community failed', { botId: bot.id }, String(e).slice(0, 200));
  }
}

/** 打开清理违规时进入试运行；不写是哪个群时，所有还没开始的都算 */
export const startTrials = (botId: string, id?: string) =>
  db.execute(`UPDATE communities SET trial_since = ? WHERE bot_id = ? AND trial_since IS NULL${id ? ' AND community_id = ?' : ''}`, [Date.now(), botId, ...(id ? [id] : [])]);

/** 主人点了“正式开始”，或者退回试运行 */
export const setLive = (botId: string, id: string, live: boolean) =>
  live
    ? db.execute('UPDATE communities SET live_at = ? WHERE bot_id = ? AND community_id = ? AND live_at IS NULL', [Date.now(), botId, id])
    : db.execute('UPDATE communities SET live_at = NULL, notified_at = NULL, trial_since = ? WHERE bot_id = ? AND community_id = ?', [Date.now(), botId, id]);

/** 占住“告诉主人可以正式开始了”这件事，只有第一个返回 true */
export const claimTrialNotice = async (botId: string, id: string) =>
  (await db.execute('UPDATE communities SET notified_at = ? WHERE bot_id = ? AND community_id = ? AND notified_at IS NULL', [Date.now(), botId, id])).changes > 0;
