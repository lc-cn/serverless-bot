import { liveState } from '@/lib/bots/discord-socket';
import type { BotSettings } from '@/lib/bots/bot-settings';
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
};

/** Discord 收不收得到频道里的话、知不知道谁进了群，看长连接和开发者后台，不看服务器里的权限 */
export function withLive(bot: BotConfig, access: GroupAccess): GroupAccess {
  if (bot.platform !== 'discord' || access.state !== 'in') return access;
  const live = liveState(bot);
  return { ...access, can: { ...access.can, hear: live.on && live.hears, join: live.on && live.members } };
}

export async function groupsOverview(bot: BotConfig, { notifyTo, notifyUrl, notifyAuto, paused }: BotSettings): Promise<GroupsOverview> {
  const [communities, channels, settings, place] = await Promise.all([listCommunities(bot.id), listAllChannels(bot.id), listGroupSettings(bot.id), notifyTo || notifyUrl ? null : ownerPlace(bot.id, { notifyTo, notifyUrl, notifyAuto })]);
  const byCommunity = Map.groupBy(channels, (c) => c.communityId);
  return {
    communities: communities.map((c) => ({ ...c, access: c.access && withLive(bot, c.access), channels: (byCommunity.get(c.id) ?? []).map(({ id, name }) => ({ id, name })) })),
    ...settings,
    notify: { notifyTo, notifyUrl, ...(place && { auto: place.to.name || place.to.id }) },
    paused,
  };
}
