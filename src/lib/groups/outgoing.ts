import { AsyncLocalStorage } from 'node:async_hooks';
import type { Bot } from '@/core/bot';
import { canModerate } from '@/lib/bots/platform-abilities';
import { isAiSending } from '@/lib/chat/ai-message';
import type { BotEvent, Message, SendResult, SendTarget } from '@/types';
import { communityOfPeer } from './homes';
import { communityIdOf } from './ids';
import { getGroupSettings } from './settings';
import { findLinks, findWord, isAllowedHost, normalize } from './text';

/** 机器人自己在群里说话前的检查：去掉 @ 全体，不说这个群的违禁词，AI 写的不带没放行的网址 */

const owner = new AsyncLocalStorage<true>();
/** 主人亲自发的、群发的和发给主人的提醒，照原样发 */
export const withoutCheck = <T>(send: () => Promise<T>): Promise<T> => owner.run(true, send);

const EVERYONE = /<@all>|[@＠](?=\s*(?:(?:everyone|here)(?!\w|\.\w)|全体|所有人))/gi;
const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** 把违禁词换成星号；写法绕来绕去、换不掉时返回 null */
function maskWords(text: string, words: readonly string[]): string | null {
  if (!findWord(text, words)) return text;
  const masked = words.reduce((s, w) => s.replace(new RegExp(escape(w.trim()), 'gi'), (x) => '*'.repeat([...x].length)), text);
  if (!findWord(masked, words)) return masked;
  const plain = words.reduce((s, w) => s.replaceAll(normalize(w).trim() || '\0', '*'), normalize(masked));
  return findWord(plain, words) ? null : plain;
}

/** 处理要发到一个群里的消息；整条都不能发时返回 null */
export async function checkOutgoing(bot: { id: string; platform: string }, message: Message, communityId: string | null): Promise<Message | null> {
  const cleanup = communityId ? (await getGroupSettings(bot.id, communityId)).cleanup : null;
  const ai = isAiSending();
  const next: Message = [];
  for (const seg of message) {
    if (seg.type !== 'text') {
      next.push(seg);
      continue;
    }
    // 主人在定时消息里写的 @ 全体照样提醒
    let text: string | null = seg.data.mentionAll ? String(seg.data.text ?? '') : String(seg.data.text ?? '').replace(EVERYONE, '');
    if (cleanup?.enabled) {
      if (ai && cleanup.links) for (const link of findLinks(text)) if (!isAllowedHost(link.host, cleanup.sites)) text = text.replace(link.text, '');
      text = maskWords(text, cleanup.words);
      if (text === null) return null;
    }
    next.push(text === seg.data.text ? seg : { ...seg, data: { ...seg.data, text } });
  }
  return next;
}

const REFUSED: SendResult = { success: false, error: '回复里有这个群的违禁词，没有发出去' };

/** 包一层，让机器人往群里说的每句话都先检查。方法都绑回原来的机器人，reply 里面再调 sendMessage 时不会查两遍 */
export function withOutgoingCheck(bot: Bot): Bot {
  if (!canModerate(bot.platform)) return bot;
  const send = async (message: Message, where: () => Promise<string | null>, go: (message: Message) => Promise<SendResult>): Promise<SendResult> => {
    if (owner.getStore()) return go(message);
    let checked: Message | null = message;
    try {
      // 查不出是哪个群时也要去掉 @ 全体
      checked = await checkOutgoing(bot, message, await where().catch(() => null));
    } catch (e) {
      console.warn('[groups] check outgoing failed', { botId: bot.id }, String(e).slice(0, 200));
    }
    return checked ? go(checked) : REFUSED;
  };
  const toGroup = (groupId: string | undefined, message: Message, go: (message: Message) => Promise<SendResult>) => (groupId ? send(message, () => communityOfPeer(bot, groupId), go) : go(message));
  const sendMessage = (target: SendTarget, message: Message) => toGroup(target.type === 'group' ? target.groupId : undefined, message, (m) => bot.sendMessage(target, m));
  const reply = (event: BotEvent, message: Message) => {
    const { groupId } = event as { groupId?: string };
    const inGroup = event.type !== 'request' && groupId && (event.type === 'notice' || event.subType === 'group');
    return inGroup ? send(message, async () => communityIdOf(event) ?? communityOfPeer(bot, groupId), (m) => bot.reply(event, m)) : bot.reply(event, message);
  };
  const text = (x: string): Message => [{ type: 'text', data: { text: x } }];
  const checked: Partial<Bot> = {
    sendMessage,
    reply,
    sendGroupMessage: (groupId, message) => sendMessage({ type: 'group', groupId }, message),
    sendText: (target, x) => sendMessage(target, text(x)),
    replyText: (event, x) => reply(event, text(x)),
  };
  return new Proxy(bot, {
    get(target, prop) {
      if (Object.hasOwn(checked, prop)) return checked[prop as keyof Bot];
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
