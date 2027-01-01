import { adapterRegistry } from '@/core';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { db, getKvRedis } from '@/lib/data-layer';
import { dropEventLogs } from '@/lib/kv/kv-logs';
import { storage } from '@/lib/persistence';
import { chatCacheKey } from '@/lib/persistence/chat-store';
import { noteLeft, peersOf } from './communities';
import { deleteContactsOf } from './members';
import { getGroupSettings } from './settings';
import { dropPromise, forgetWritten, listPromises, listStates } from './summary-store';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** 处理记录里的原文、滚动小结、离开以后群的数据各留多久。离开后留半天，免得误踢再拉回来时什么都没了 */
const EXCERPT_DAYS = 30;
const SUMMARY_DAYS = 7;
const AFTER_LEFT_MS = 12 * HOUR_MS;
/** Discord 不通知机器人被移出了服务器，隔几小时自己对一遍 */
const CHECK_LEFT_HOURS = 6;
/** 占住以后这么久还没写结果，就是中途停了 */
const STUCK_MS = 10 * 60_000;

type BotRef = { id: string; platform: string };

/** 一个群里早于某个时间的聊天记录，连同缓存 */
const deleteMessages = async (bot: BotRef, communityId: string, before: number) => deleteFrom(bot, await peersOf(bot, communityId), before);

async function deleteFrom(bot: BotRef, peerIds: string[], before: number): Promise<void> {
  for (const peerId of peerIds) {
    const { changes } = await db.execute("DELETE FROM messages WHERE bot_id = ? AND peer_type = 'group' AND peer_id = ? AND created_at < ?", [bot.id, peerId, new Date(before).toISOString()]);
    // 缓存里的那份只在数据库读不到时用，整个删掉就行
    if (changes > 0) await getKvRedis().del(chatCacheKey(bot.platform, bot.id, 'group', peerId));
  }
  // 运行记录里也有群里说的话
  const peers = new Set(peerIds);
  await dropEventLogs(bot.platform, bot.id, (x) => x.timestamp < before && Boolean(x.groupId && peers.has(String(x.groupId))));
}

/** 用没用过群管理：现在关着、设置坏了也算用过。查不到时抛出，下次再来，不能当成没用过 */
async function wasManaged(botId: string, communityId: string): Promise<boolean> {
  const who = [botId, communityId];
  return Boolean(
    (await db.queryOne("SELECT bot_id FROM community_settings WHERE bot_id = ? AND community_id IN ('', ?) LIMIT 1", who)) ||
      (await db.queryOne('SELECT id FROM community_actions WHERE bot_id = ? AND community_id = ? LIMIT 1', who)),
  );
}

/** 删掉一个群的全部数据。没用过群管理的，聊天记录照旧归主人管，不删 */
export async function deleteCommunityData(bot: BotRef, communityId: string): Promise<void> {
  if (await wasManaged(bot.id, communityId)) {
    await deleteContactsOf(bot, communityId);
    await deleteMessages(bot, communityId, Date.now() + DAY_MS);
  }
  // communities 放最后：中途停了，下次还能接着删
  for (const table of ['community_actions', 'community_members', 'community_summaries', 'community_settings', 'community_channels', 'communities']) {
    await db.execute(`DELETE FROM ${table} WHERE bot_id = ? AND community_id = ?`, [bot.id, communityId]);
  }
}

/** 主人要删掉一个群的记录。机器人还在群里，所以设置、信任的人和说过“不总结我”的人留着 */
export async function deleteCommunityRecords(bot: BotRef, communityId: string): Promise<void> {
  const where: [string, string] = [bot.id, communityId];
  await deleteContactsOf(bot, communityId);
  await deleteMessages(bot, communityId, Date.now() + DAY_MS);
  await db.execute('DELETE FROM community_actions WHERE bot_id = ? AND community_id = ?', where);
  await forgetWritten(...where);
  await db.execute('DELETE FROM community_members WHERE bot_id = ? AND community_id = ? AND trusted = 0 AND no_summary <= 0', where);
  await db.execute('UPDATE community_members SET joined_at = NULL, strikes = 0, last_strike_at = NULL WHERE bot_id = ? AND community_id = ?', where);
  await db.execute('UPDATE community_members SET name = NULL WHERE bot_id = ? AND community_id = ? AND trusted = 0', where);
}

async function purgeLeft(now: number): Promise<void> {
  const rows = await db.query<{ id: string; platform: string; community_id: string }>(
    'SELECT b.id, b.platform, c.community_id FROM communities c JOIN bots b ON b.id = c.bot_id WHERE c.active = 0 AND c.left_at < ? LIMIT 200',
    [now - AFTER_LEFT_MS],
  );
  for (const { community_id, ...bot } of rows) await deleteCommunityData(bot, community_id).catch((e) => console.error('[groups] delete left group failed', { botId: bot.id }, e));
}

/** 打开了总结的群，聊天记录最多留 30 天，就算主人选了一直保留 */
async function purgeSummarized(now: number): Promise<void> {
  const rows = await db.query<{ id: string; platform: string; community_id: string }>(
    `SELECT b.id, b.platform, c.community_id FROM communities c JOIN bots b ON b.id = c.bot_id
     WHERE c.bot_id IN (SELECT bot_id FROM community_settings WHERE json LIKE '%"summary":%')`,
  );
  for (const { community_id, ...bot } of rows) {
    const { enabled, keepDays } = (await getGroupSettings(bot.id, community_id)).summary;
    if (!enabled) continue;
    // 改成留得更久、还没在群里重新说明的，先按说过的天数
    const told = [...(await listStates(bot.id)).values()].flatMap((s) => (s.communityId === community_id && s.told ? [s.told.keepDays] : []));
    await deleteMessages(bot, community_id, now - Math.min(keepDays, ...told) * DAY_MS).catch((e) => console.error('[groups] trim messages failed', { botId: bot.id }, e));
  }
}

/** 关掉了总结、后来改成留得更久的，以前答应过的天数照样做到 */
async function keepPromises(now: number): Promise<void> {
  for (const x of await listPromises()) {
    const before = now - x.keepDays * DAY_MS;
    try {
      await deleteFrom({ id: x.botId, platform: x.platform }, [x.id], Math.min(before, x.until));
      if (before >= x.until) await dropPromise(x);
    } catch (e) {
      console.error('[groups] trim messages failed', { botId: x.botId }, e);
    }
  }
}

/** 聊天记录能选的保留时间最短也是 30 天，所以不用再和它比 */
const purgeExcerpts = (now: number) => db.execute('UPDATE community_actions SET excerpt = NULL WHERE excerpt IS NOT NULL AND at < ?', [now - EXCERPT_DAYS * DAY_MS]);

const liveBot = async (botId: string) => {
  const config = await storage.getBot(botId);
  return isBotOn(config) ? (adapterRegistry.get(config.platform)?.getOrCreateBot(config) ?? null) : null;
};

/** 停用了的也要能查：停用期间被移出群，数据照样要删 */
const anyBot = async (botId: string) => {
  const config = await storage.getBot(botId);
  return config ? (adapterRegistry.get(config.platform)?.getOrCreateBot(config) ?? null) : null;
};

const LOOK_MAX = 300;
const LOOK_AT_ONCE = 5;
/** 被移出的通知可能没收到。用过群管理的，每个群隔半天核对一次还在不在 */
async function findLeftOneByOne(now: number): Promise<void> {
  const rows = await db.query<{ bot_id: string; community_id: string }>(
    `SELECT c.bot_id, c.community_id FROM communities c JOIN bots b ON b.id = c.bot_id
     WHERE c.active = 1 AND b.platform IN ('telegram', 'qq') AND (c.access_at IS NULL OR c.access_at < ?) AND c.bot_id IN (SELECT bot_id FROM community_settings)
     ORDER BY c.access_at LIMIT ${LOOK_MAX}`,
    [now - 10 * HOUR_MS],
  );
  for (let i = 0; i < rows.length; i += LOOK_AT_ONCE) {
    await Promise.all(
      rows.slice(i, i + LOOK_AT_ONCE).map(async ({ bot_id, community_id }) => {
        // 一个机器人出错不耽误别的
        const access = await anyBot(bot_id)
          .then((bot) => bot?.checkAccess(community_id))
          .catch(() => undefined);
        if (access?.state === 'out') await noteLeft(bot_id, community_id);
        else await db.execute('UPDATE communities SET access_at = ? WHERE bot_id = ? AND community_id = ?', [now, bot_id, community_id]);
      }),
    );
  }
}

async function findLeft(): Promise<void> {
  const rows = await db.query<{ bot_id: string; community_id: string }>("SELECT c.bot_id, c.community_id FROM communities c JOIN bots b ON b.id = c.bot_id WHERE c.active = 1 AND b.platform = 'discord'");
  for (const [botId, some] of Map.groupBy(rows, (r) => r.bot_id)) {
    const now = await (await anyBot(botId))?.listCommunityIds();
    if (now) for (const { community_id } of some) if (!now.includes(community_id)) await noteLeft(botId, community_id);
  }
}

/** 处理到一半程序停了的，不补做：隔了这么久再删、再禁言反而奇怪。告诉主人 */
export async function closeStuckActions(now = Date.now()): Promise<void> {
  const rows = await db.query<{ id: string; bot_id: string }>('SELECT id, bot_id FROM community_actions WHERE trial = 0 AND delete_result IS NULL AND at < ? LIMIT 500', [now - STUCK_MS]);
  for (const [botId, some] of Map.groupBy(rows, (r) => r.bot_id)) {
    let count = 0;
    for (const { id } of some) count += (await db.execute("UPDATE community_actions SET delete_result = 'interrupted' WHERE id = ? AND delete_result IS NULL", [id])).changes;
    const bot = count ? await liveBot(botId) : null;
    if (!bot) continue;
    const settings = await getBotSettings(botId);
    const zh = ownerReadsChinese(bot.name, settings);
    await tellOwner(bot, settings, zh ? `⚠️ 机器人「${bot.name}」有 ${count} 条违规消息处理到一半中断了，可能还在群里。请到控制台的「群管理」里看一下。` : `⚠️ Your bot (机器人) “${bot.name}” was interrupted while handling ${count} message(s) that broke the rules. They may still be in the group. Please check Groups in the console.`);
  }
}

/** 每小时跟着聊天记录的清理一起跑。一项出错不影响别的 */
export async function purgeGroups(now = Date.now()): Promise<void> {
  const jobs: [string, () => Promise<unknown>][] = [
    ['excerpts', () => purgeExcerpts(now)],
    ['summaries', () => db.execute('DELETE FROM community_summaries WHERE created_at < ?', [now - SUMMARY_DAYS * DAY_MS])],
    ['summarized', () => purgeSummarized(now)],
    ['promises', () => keepPromises(now)],
    ['stuck', () => closeStuckActions(now)],
    ...(Math.floor(now / HOUR_MS) % CHECK_LEFT_HOURS === 0 ? [['find left', findLeft] as [string, () => Promise<unknown>]] : []),
    ['look', () => findLeftOneByOne(now)],
    ['left', () => purgeLeft(now)],
  ];
  for (const [name, job] of jobs) await job().catch((e) => console.error(`[groups] purge ${name} failed`, e));
}
