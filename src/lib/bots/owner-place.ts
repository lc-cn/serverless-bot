import { adapterRegistry } from '@/core';
import type { Bot } from '@/core/bot';
import { personOfOwner, orMissing, stillTheirs, type Person } from '@/lib/assistant/people';
import { storage } from '@/lib/persistence';
import type { BotConfig } from '@/types';
import { getBotSettings, type BotSettings } from './bot-settings';
import { isBotOn } from './is-bot-on';
import { canPush, PUSH } from './platform-abilities';

type To = NonNullable<BotSettings['notifyTo']>;
type Where = Pick<BotSettings, 'notifyTo' | 'notifyUrl' | 'notifyAuto'>;
export type OwnerPlace = { /** 由哪个机器人去说 */ via: BotConfig; to: To };

const asTo = (person: Person): To => ({ type: 'private', id: person.peerId, name: person.name });

/** 主人在这个机器人上连过、同意过的账号 */
async function ownAccount(bot: BotConfig, uses: BotSettings['uses']): Promise<To | null> {
  if (!bot.ownerId || !uses.includes('self')) return null;
  const person = await orMissing(personOfOwner(bot.id, bot.ownerId), null);
  return person?.agreedAt && stillTheirs(person, bot) ? asTo(person) : null;
}

/** 这个机器人自己能找到主人的地方 */
async function own(bot: BotConfig, settings: BotSettings): Promise<To | null> {
  if (!canPush(bot.platform)) return null;
  return settings.notifyTo ?? (settings.notifyAuto ? ownAccount(bot, settings.uses) : null);
}

/**
 * 有事时在聊天软件里告诉主人的地方。选过的按选的；没选过，就用他连过助手的账号，
 * 再没有，就由他另一个找得到他的机器人去说（网页聊天的机器人自己发不出消息）。
 * 填了群机器人地址或选了不用发的，不替他做主。
 */
export async function ownerPlace(botId: string, settings: Where): Promise<OwnerPlace | null> {
  const bot = await storage.getBot(botId);
  if (!bot) return null;
  if (settings.notifyTo && canPush(bot.platform)) return { via: bot, to: settings.notifyTo };
  if (settings.notifyUrl || !settings.notifyAuto || !bot.ownerId) return null;
  const mine = await own(bot, { ...(await getBotSettings(botId)), ...settings });
  if (mine) return { via: bot, to: mine };
  const others = await Promise.all(PUSH.map((platform) => storage.getBotsByPlatform(platform, bot.ownerId)));
  for (const other of others.flat()) {
    if (other.id === bot.id || !isBotOn(other)) continue;
    const to = await own(other, await getBotSettings(other.id));
    // 别的机器人选的是群时不借用：那边的人不一定该看到这边的客人
    if (to?.type === 'private') return { via: other, to };
  }
  return null;
}

export const botOf = (config: BotConfig): Bot => adapterRegistry.get(config.platform)!.getOrCreateBot(config);

/** 主人自己在这个机器人上的私聊账号：他试机器人时说的话，不用提醒他去回，也不算客人 */
export async function ownersPeers(botId: string): Promise<Set<string>> {
  try {
    const [bot, settings] = await Promise.all([storage.getBot(botId), getBotSettings(botId)]);
    if (!bot) return new Set();
    return new Set([settings.notifyTo?.type === 'private' ? settings.notifyTo.id : null, (await ownAccount(bot, settings.uses))?.id].filter((x) => x != null));
  } catch {
    return new Set();
  }
}
