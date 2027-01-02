import type { Bot } from '@/core/bot';
import { DEFAULT_BOT_SETTINGS, getBotSettings, type BotSettings } from '@/lib/bots/bot-settings';
import { canAssist } from '@/lib/bots/platform-abilities';
import { isAnyOn } from '@/lib/groups/settings';
import { storage } from '@/lib/persistence';
import type { BotEvent, MessageEvent } from '@/types';
import { claimLink, codeIn } from './links';
import { findPerson, orMissing, stillTheirs, type Person } from './people';

/** 一条消息是不是归助手管。归它的不进聊天记录、联系人、运行记录和队列 */

export type Mine = { settings: BotSettings; event: MessageEvent } & (
  | { who: 'person'; person: Person }
  /** 发来了连账号的码；ok 是对上了 */
  | { who: 'code'; ok: boolean }
  /** 只给主人自己用的机器人，别人来找它 */
  | { who: 'stranger' }
  /** 是主人，但机器人换成了别的账号，要重新连 */
  | { who: 'stale'; person: Person }
  /** 在群里叫它 */
  | { who: 'group' }
);

/**
 * 要在消息写进任何地方之前问。返回 null 的照常走客服流程。
 * 读设置出错时抛出，让平台重发：当成没开的话，主人的私事就进了聊天记录
 */
export async function whoseMessage(bot: Bot, event: BotEvent): Promise<Mine | null> {
  if (event.type !== 'message' || event.platform === 'sandbox' || event.inPersonalAccount || !canAssist(bot.platform)) return null;
  const saved = await orMissing(getBotSettings(bot.id), null);
  // 个人微信里说的都是私事，设置成了什么样都不能当成客人的话记下来
  const isClaw = bot.platform === 'wechat_claw';
  const settings: BotSettings | null = isClaw ? { ...(saved ?? DEFAULT_BOT_SETTINGS), uses: ['self'] } : saved;
  if (!settings?.uses.includes('self')) return null;
  /** 没说还要回答客户或管理群的，就是私人助手 */
  const onlySelf = !settings.uses.some((use) => use === 'answer' || use === 'groups');
  const mine = { settings, event };
  /** 群管理开着的，清理违规和入群时的回答还要照常 */
  const keepsOut = async () => isClaw || (onlySelf && !(await isAnyOn(bot.id)));
  if (event.subType !== 'private') return onlySelf && !event.edited && event.tapped === undefined && (await bot.isAddressed(event)) && (await keepsOut()) ? { ...mine, who: 'group' } : null;

  const peerId = event.sender?.userId;
  if (!peerId) return isClaw ? { ...mine, who: 'stranger' } : null;
  const [config, person] = await Promise.all([storage.getBot(bot.id), orMissing(findPerson(bot.id, peerId), undefined)]);
  // 还没执行数据库迁移
  if (person === undefined || !config) return isClaw ? { ...mine, who: 'stranger' } : null;
  const code = event.edited || event.tapped !== undefined ? null : codeIn(event.rawContent);
  if (code) {
    const ok = await claimLink(bot.id, code.code, { id: peerId, name: event.sender.fullName || event.sender.nickname || '' });
    // 8 位数字也可能是订单号，对不上就当成普通的话
    if (ok || code.kind === 'start') return { ...mine, who: 'code', ok };
  }
  if (person && stillTheirs(person, config)) return { ...mine, who: 'person', person };
  // 他以为还在对助手说，不能当成客人的话记下来
  if (person && person.ownerId === config.ownerId) return { ...mine, who: 'stale', person };
  return (await keepsOut()) ? { ...mine, who: 'stranger' } : null;
}
