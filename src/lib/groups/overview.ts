import { liveState } from '@/lib/bots/discord-socket';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { db } from '@/lib/data-layer';
import { ownerPlace } from '@/lib/bots/owner-place';
import type { BotConfig, GroupAccess } from '@/types';
import type { Card, GroupSettings } from './cards';
import { listAllChannels, listCommunities, type Community } from './communities';
import { listGroupSettings } from './settings';

/** 群管理页面要的全部内容 */
export type GroupsOverview = {
  communities: (Community & { channels: { id: string; name: string }[] })[];
  shared: GroupSettings;
  own: { communityId: string; settings: GroupSettings; changed: Partial<Record<Card, string[]>> }[];
  /** auto：没选过时，会自动告诉谁 */
  notify: Pick<BotSettings, 'notifyTo' | 'notifyUrl'> & { auto?: string };
  paused: boolean;
  /** 近 7 天每个群删了几条、几个人被禁言或移出、来了几个新人，没删成的和试运行只记下的各几条；没有的群不写 */
  week: { communityId: string; deleted: number; muted: number; joined: number; failed: number; trial: number }[];
};

/** Discord 收不收得到频道里的话、知不知道谁进了群，看长连接和开发者后台，不看服务器里的权限 */
export function withLive(bot: BotConfig, access: GroupAccess): GroupAccess {
  if (bot.platform !== 'discord' || access.state !== 'in') return access;
  const live = liveState(bot);
  return { ...access, can: { ...access.can, hear: live.on && live.hears, join: live.on && live.members } };
}

const WEEK_MS = 7 * 24 * 60 * 60_000;

export async function weekOf(botId: string, since = Date.now() - WEEK_MS, until = Date.now()): Promise<GroupsOverview['week']> {
  const [acts, joins] = await Promise.all([
    db.query<{ community_id: string; deleted: number; muted: number; failed: number; trial: number }>(
      `SELECT community_id, SUM(CASE WHEN trial = 0 AND delete_result = 'ok' THEN 1 ELSE 0 END) AS deleted, COUNT(DISTINCT CASE WHEN mute_result IN ('ok', 'removed') THEN user_id END) AS muted,
       SUM(CASE WHEN trial = 0 AND delete_result <> 'ok' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN trial = 0 THEN 0 ELSE 1 END) AS trial
       FROM community_actions WHERE bot_id = ? AND at > ? AND at <= ? AND undone_at IS NULL GROUP BY community_id`,
      [botId, since, until],
    ),
    db.query<{ community_id: string; n: number }>('SELECT community_id, COUNT(*) AS n FROM community_members WHERE bot_id = ? AND joined_at > ? AND joined_at <= ? GROUP BY community_id', [botId, since, until]),
  ]);
  const week = new Map<string, GroupsOverview['week'][number]>();
  const of = (communityId: string) => week.get(communityId) ?? week.set(communityId, { communityId, deleted: 0, muted: 0, joined: 0, failed: 0, trial: 0 }).get(communityId)!;
  for (const r of acts) Object.assign(of(r.community_id), { deleted: Number(r.deleted), muted: Number(r.muted), failed: Number(r.failed), trial: Number(r.trial) });
  for (const r of joins) of(r.community_id).joined = Number(r.n);
  return [...week.values()];
}

export async function groupsOverview(bot: BotConfig, { notifyTo, notifyUrl, notifyAuto, paused }: BotSettings): Promise<GroupsOverview> {
  const [communities, channels, settings, week, place] = await Promise.all([listCommunities(bot.id), listAllChannels(bot.id), listGroupSettings(bot.id), weekOf(bot.id), notifyTo || notifyUrl ? null : ownerPlace(bot.id, { notifyTo, notifyUrl, notifyAuto })]);
  const byCommunity = Map.groupBy(channels, (c) => c.communityId);
  return {
    communities: communities.map((c) => ({ ...c, access: c.access && withLive(bot, c.access), channels: (byCommunity.get(c.id) ?? []).map(({ id, name }) => ({ id, name })) })),
    ...settings,
    notify: { notifyTo, notifyUrl, ...(place && { auto: place.to.name || place.to.id }) },
    paused,
    week,
  };
}
