import { db } from '@/lib/data-layer';
import type { MessageEvent } from '@/types';
import { communityIdOf } from './ids';

/** Discord 的频道属于哪个服务器。频道不会换服务器，查过一次就记住 */

const MAX_KNOWN = 20_000;
const homes = new Map<string, string>();
const keyOf = (botId: string, channelId: string) => `${botId}\n${channelId}`;

export function rememberHome(botId: string, channelId: string, communityId: string): void {
  if (homes.size >= MAX_KNOWN) homes.clear();
  homes.set(keyOf(botId, channelId), communityId);
}

/** 往这个会话里发消息，是在哪个群里说话。Discord 的频道没见过时返回 null */
export async function communityOfPeer(bot: { id: string; platform: string }, groupId: string): Promise<string | null> {
  if (bot.platform !== 'discord') return communityIdOf({ type: 'message', subType: 'group', platform: bot.platform, groupId } as MessageEvent);
  const known = homes.get(keyOf(bot.id, groupId));
  if (known) return known;
  const row = await db.queryOne<{ community_id: string }>('SELECT community_id FROM community_channels WHERE bot_id = ? AND channel_id = ?', [bot.id, groupId]);
  if (row) rememberHome(bot.id, groupId, row.community_id);
  return row?.community_id ?? null;
}
