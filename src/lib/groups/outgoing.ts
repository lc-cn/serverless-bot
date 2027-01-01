import { AsyncLocalStorage } from 'node:async_hooks';
import type { Bot } from '@/core/bot';
import { canModerate } from '@/lib/bots/platform-abilities';
import { isAiSending } from '@/lib/chat/ai-message';
import type { BotEvent, Message, SendResult, SendTarget } from '@/types';
import { communityOfPeer } from './homes';
import { communityIdOf } from './ids';
import { getGroupSettings } from './settings';
import { findLinks, findWord, isAllowedHost, mapped } from './text';

/** 机器人自己在群里说话前的检查：去掉 @ 全体，不说这个群的违禁词，AI 写的不带没放行的网址 */

const owner = new AsyncLocalStorage<true>();
/** 主人亲自发的、群发的和发给主人的提醒，照原样发 */
export const withoutCheck = <T>(send: () => Promise<T>): Promise<T> => owner.run(true, send);

const EVERYONE = /<@all>|(?<![@＠])[@＠]+(?=\s*(?:(?:everyone|here)(?!\w|\.\w)|全体|所有人))/gi;
/** 去掉一处以后剩下的可能又拼成一个，所以去到没有为止 */
function dropEveryone(text: string): string {
  for (;;) {
    const next = text.replace(EVERYONE, '');
    if (next === text) return text;
    text = next;
  }
}

/** 排版符号发出去以后看不见，夹在字中间也算说了 */
const MARKS = /[*_~`|\\]/;

/** 把违禁词换成星号 */
function maskWords(text: string, words: readonly string[]): string {
  const plain = mapped(text, { skip: MARKS });
  const hidden = new Set<number>();
  for (const w of words) {
    const word = mapped(w.trim(), { skip: MARKS }).text;
    if (!word) continue;
    for (let at = plain.text.indexOf(word); at >= 0; at = plain.text.indexOf(word, at + 1)) for (let i = at; i < at + word.length; i++) hidden.add(i);
  }
  if (!hidden.size) return text;
  const spots = new Map([...hidden].map((i) => [plain.from[i], plain.to[i]]));
  let out = '';
  for (let at = 0; at < text.length; ) {
    const end = spots.get(at);
    out += end ? '＊' : text[at];
    at = end ?? at + 1;
  }
  return out;
}

/** 去掉没放行的网址，换了写法的也认得出 */
function dropLinks(text: string, sites: readonly string[]): string {
  for (const skip of [undefined, MARKS]) {
    for (let round = 0; round < 5; round++) {
      const bad = findLinks(text, skip).filter((x) => !isAllowedHost(x.host, sites));
      if (!bad.length) break;
      // 从后往前去，前面的位置不变
      for (const { from, to } of bad.reverse()) text = text.slice(0, from) + text.slice(to);
    }
  }
  return text;
}

type Rules = { links: boolean; sites: readonly string[]; words: readonly string[] };
export const cleaned = (message: Message, rules: Rules | null): Message =>
  message.map((seg) => {
    if (seg.type !== 'text') return seg;
    const said = String(seg.data.text ?? '');
    // 主人在定时消息里写的 @ 全体照样提醒
    let text = seg.data.mentionAll ? said : dropEveryone(said);
    if (rules?.links) text = dropLinks(text, rules.sites);
    if (rules) text = maskWords(text, rules.words);
    return text === said ? seg : { ...seg, data: { ...seg.data, text } };
  });

/** 处理要发到一个群里的消息。网址只查 AI 写的 */
export async function checkOutgoing(bot: { id: string; platform: string }, message: Message, communityId: string | null): Promise<Message> {
  const ai = isAiSending();
  const cleanup = communityId ? (await getGroupSettings(bot.id, communityId)).cleanup : null;
  return cleaned(message, cleanup?.enabled ? { ...cleanup, links: cleanup.links && ai } : null);
}

const REFUSED: SendResult = { success: false, error: '要转发的消息里有这个群的违禁词，没有转发' };

/** 包一层，让机器人往群里说的每句话都先检查。方法都绑回原来的机器人，reply 里面再调 sendMessage 时不会查两遍 */
export function withOutgoingCheck(bot: Bot): Bot {
  if (!canModerate(bot.platform)) return bot;
  const send = async (message: Message, where: () => Promise<string | null>, go: (message: Message) => Promise<SendResult>): Promise<SendResult> => {
    if (owner.getStore()) return go(message);
    // 查不出是哪个群、读不到设置时也要去掉 @ 全体
    let checked = cleaned(message, null);
    try {
      checked = await checkOutgoing(bot, message, await where().catch(() => null));
    } catch (e) {
      console.warn('[groups] check outgoing failed', { botId: bot.id }, String(e).slice(0, 200));
    }
    return go(checked);
  };
  const toGroup = (groupId: string | undefined, message: Message, go: (message: Message) => Promise<SendResult>) => (groupId ? send(message, () => communityOfPeer(bot, groupId), go) : go(message));
  const sendMessage = (target: SendTarget, message: Message) => toGroup(target.type === 'group' ? target.groupId : undefined, message, (m) => bot.sendMessage(target, m));
  const reply = (event: BotEvent, message: Message) => {
    const { groupId } = event as { groupId?: string };
    const inGroup = event.type !== 'request' && groupId && (event.type === 'notice' || event.subType === 'group');
    return inGroup ? send(message, async () => communityIdOf(event) ?? communityOfPeer(bot, groupId), (m) => bot.reply(event, m)) : bot.reply(event, message);
  };
  /** 转发的改不了内容，有违禁词就不转 */
  const forward: Bot['forward'] = async (target, event) => {
    if (target.type === 'group' && target.groupId && !owner.getStore()) {
      const id = await communityOfPeer(bot, target.groupId).catch(() => null);
      const cleanup = id ? (await getGroupSettings(bot.id, id)).cleanup : null;
      if (cleanup?.enabled && findWord(event.rawContent ?? '', cleanup.words)) return REFUSED;
    }
    return bot.forward(target, event);
  };
  const text = (x: string): Message => [{ type: 'text', data: { text: x } }];
  const checked: Partial<Bot> = {
    sendMessage,
    reply,
    forward,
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
