import { adapterRegistry } from '@/core';
import { withoutCheck } from '@/lib/groups/outgoing';
import type { Bot } from '@/core/bot';
import { getBotSettings, getChatPausedUntil, PAUSE_AFTER_MANUAL_REPLY_MS, PAUSE_FOREVER, pauseChat, type ChatPeer } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { storage } from '@/lib/persistence';
import { db, getKvRedis } from '@/lib/data-layer';
import { allowBotAction } from '@/lib/security/rate-limit';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { Message, MessageEvent, NoticeEvent, SendResult, SendTarget } from '@/types';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from './chat-memory-peer';
import { tailOf } from './peer-tail';
import { peerOfTarget, recordBotMessage, withHistory } from './record-history';
import { canKeep, keepReply } from './kept-replies';
import { saveWebReply } from '@/lib/webchat/messages';
import { clearWaiting } from './waiting';

/** 在聊天软件里引用一条提醒回复，就发给提醒里说话的那个人；记这么久 */
const KEEP_SEC = 7 * 24 * 60 * 60;
/** botId：说话的人找的是哪个机器人，提醒可能是主人另一个机器人发的。以前记下的没有 */
type About = ChatPeer & { name: string; botId?: string };
/** 刚收到过提醒的聊天；这时直接说话，多半是想回客人 */
const NUDGE_SEC = 30 * 60;
/** 最近提醒过的几个人，新的在前。不引用也能回给他们，所以不留太久 */
const RECENT = 5;
const RECENT_SEC = 24 * 60 * 60;
/** 问了“发给谁”以后，等他回数字 */
const HELD_SEC = 10 * 60;
const nudgeKey = (botId: string, chat: ChatPeer) => `bots:notified:${botId}:${chat.peerId}`;
const recentKey = (botId: string, chat: ChatPeer) => `bots:told-about:${botId}:${chat.peerId}`;
const heldKey = (botId: string, chat: ChatPeer) => `bots:to-pass:${botId}:${chat.peerId}`;
const keyOf = (botId: string, chat: ChatPeer, messageId: string) => `bots:notice:${botId}:${chat.peerType}:${chat.peerId}:${messageId}`;
const samePerson = (a: About, b: About) => a.peerType === b.peerType && a.peerId === b.peerId && a.botId === b.botId;
const readKv = async <T>(key: string): Promise<T | null> => {
  const saved = await getKvRedis().get<string | T>(key).catch(() => null);
  return typeof saved === 'string' ? (JSON.parse(saved) as T) : saved;
};

/** 能知道引用了哪条消息的平台 */
const canQuote = (platform: string) => platform === 'telegram' || platform === 'discord';
/** 在那条消息上要做什么。Discord 不把“回复”告诉机器人，要点消息下面的按钮 */
const QUOTE = {
  telegram: { zh: '引用这条消息回复', en: 'Reply to this message' },
  discord: { zh: '点下面的“继续说”回复', en: 'Choose “Reply” below' },
};

/** 提醒发出以后，记住说的是谁。via：发提醒的机器人；botId：客人找的那个 */
export async function rememberNotice(via: Bot, to: SendTarget, sent: SendResult, who: ChatPeer & { name: string }, botId = via.id): Promise<void> {
  const chat = peerOfTarget(to);
  // 群里谁都能引用，议论的话不能发给对方，所以只认私聊里的提醒
  if (chat?.peerType !== 'contact' || !sent.success) return;
  // 自己试的时候，通知的人和说话的人是同一个
  if (botId === via.id && chat.peerType === who.peerType && chat.peerId === who.peerId) return;
  const about: About = { peerType: who.peerType, peerId: who.peerId, name: who.name, botId };
  try {
    const kv = getKvRedis();
    if (canQuote(via.platform) && sent.messageId) await kv.set(keyOf(via.id, chat, sent.messageId), JSON.stringify(about), { ex: KEEP_SEC });
    const before = (await readKv<About[]>(recentKey(via.id, chat))) ?? [];
    await kv.set(recentKey(via.id, chat), JSON.stringify([about, ...before.filter((x) => !samePerson(x, about))].slice(0, RECENT)), { ex: RECENT_SEC });
    // 正问着他上一句发给谁时不改：他说起别的，那句才会作废
    if ((await kv.get(nudgeKey(via.id, chat))) !== 'held') await kv.set(nudgeKey(via.id, chat), 1, { ex: NUDGE_SEC });
  } catch (e) {
    console.warn('[Chat] remember notice failed', e);
  }
}

/** 提醒末尾说明怎么回 */
export async function howToAnswer(bot: Bot, to: SendTarget['type'], peer: ChatPeer, said: string, via: Bot = bot): Promise<string> {
  const settings = await getBotSettings(bot.id).catch(() => null);
  const zh = /\p{Script=Han}/u.test(settings?.failureReply || said);
  const base = getPublicAppUrl();
  const url = base && `${base}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=chat&with=${encodeURIComponent(`${peer.peerType}:${peer.peerId}`)}`;
  if (to !== 'private') return url ? `\n\n${zh ? '在这里回复' : 'Answer here'}：${url}` : '';
  const where = peer.peerType === 'group' ? (zh ? '到那个群里' : 'that group') : zh ? '给对方' : 'them';
  const quote = canQuote(via.platform) ? QUOTE[via.platform as keyof typeof QUOTE] : null;
  const how = zh ? `${quote ? `${quote.zh}，或者` : ''}发“回复：你要说的话”，就会发${where}。` : `${quote ? `${quote.en}, or send` : 'Send'} “reply: your message”, and it goes to ${where}.`;
  return `\n\n${how}${url ? (zh ? `也可以打开：${url}` : ` Or open: ${url}`) : ''}`;
}

/** 以主人的身份发给对方：记进会话、不再算等着，机器人在私聊里先停一会儿，避免两边同时答 */
export async function sendAsOwner(bot: Bot, peer: ChatPeer, text: string, by?: string): Promise<SendResult & { pausedUntil: number | null; kept?: boolean }> {
  const target: SendTarget = peer.peerType === 'group' ? { type: 'group', groupId: peer.peerId } : { type: 'private', userId: peer.peerId };
  const content: Message = [{ type: 'text', data: { text } }];
  // 网页聊天的访客直接从聊天记录里取，写的时候要标明是人回的
  const result = bot.platform === 'web' ? await saveWebReply(bot.id, peer.peerId, content, 'person', by) : await withoutCheck(() => bot.sendMessage(target, content));
  const kept = !result.success && (await canKeep(bot, peer, result.error));
  if (!result.success && !kept) return { ...result, pausedUntil: null };
  if (kept) {
    // 长回复发到一半才失败：前面的对方已经收到，只存剩下的
    const { sent, unsent } = result.partial ?? { sent: '', unsent: text };
    if (sent) await recordBotMessage(bot, peer, [{ type: 'text', data: { text: sent } }], 'owner', by);
    await keepReply(bot, peer, unsent);
  }
  const [pausedUntil] = await Promise.all([holdAutoReply(bot.id, peer), clearWaiting(bot.id, peer), kept ? undefined : recordBotMessage(bot, peer, content, 'owner', by)]);
  return { success: true, messageId: result.messageId, kept, pausedUntil };
}

/** 主人直接在聊天软件里用自己的账号回了客人，和在控制台回的一样处理 */
export async function noteOwnerSaid(bot: Bot, { userId, text }: NonNullable<NoticeEvent['ownerSaid']>): Promise<void> {
  const peer: ChatPeer = { peerType: 'contact', peerId: userId };
  // 对方还没说过话的聊天，可能是主人的私事，也可能是在和别的机器人说密码，不记内容
  const known = await db.queryOne('SELECT peer_id FROM contacts WHERE platform = ? AND bot_id = ? AND peer_id = ?', [bot.platform, bot.id, userId]);
  if (known) await recordBotMessage(bot, peer, [{ type: 'text', data: { text } }], 'owner');
  await clearWaiting(bot.id, peer);
  await holdAutoReply(bot.id, peer);
}

/** 群里还有别人，不自动停 */
async function holdAutoReply(botId: string, peer: ChatPeer): Promise<number | null> {
  try {
    const current = await getChatPausedUntil(botId, peer);
    const until = Date.now() + PAUSE_AFTER_MANUAL_REPLY_MS;
    // 一直停着的是主人自己点了接手。叫他来时停的那一天，他回过就不用等满：不然第二天早上客人再问，没有人答
    if (peer.peerType === 'group' || current === PAUSE_FOREVER) return current;
    await pauseChat(botId, peer, until);
    return until;
  } catch (e) {
    console.warn('[Chat] pause auto reply failed', e);
    return null;
  }
}

type Nudge = 'told' | 'held' | null;
/** 说话的人刚收到过提醒（told），或者刚问过他发给谁（held）。每条消息都要查，可以先开始读，再交给 passAnswer */
export async function peekNudge(bot: Pick<Bot, 'id' | 'platform'>, event: MessageEvent): Promise<Nudge> {
  const chat = resolveChatMemoryPeer(event);
  if (chat?.peerType !== 'contact') return null;
  const found = await getKvRedis().get(nudgeKey(bot.id, chat)).catch(() => null);
  return found === 'held' ? 'held' : found ? 'told' : null;
}

/** “回复：可以，给他便宜 20” */
const COMMAND = /^(?:回复|回他|回她|reply)(?:\s*[:：]\s*|\s+)([\s\S]+)$/i;
/** 对助手说“回复 王总的邮件”是让它记事，写了冒号的才是回客人 */
const STRICT_COMMAND = /^(?:回复|回他|回她|reply)\s*[:：]\s*([\s\S]+)$/i;
type Held = { text: string; to: About[] };

/** 只有文字才转得过去；只发其中的文字会让人以为图片也发到了 */
const plainText = (event: MessageEvent) => (event.content.every((seg) => ['reply', 'text', 'at'].includes(seg.type)) ? messageTextFromMessageEvent(event).trim() : '');

/**
 * 收到提醒的人要回客人：引用提醒、发“回复 …”，或者直接说了、再回数字确认。
 * 把话发给对方，再告诉说话的人发到了没有。和提醒无关时返回 false
 */
export async function passAnswer(bot: Bot, event: MessageEvent, { peeked, quiet }: { peeked?: Promise<Nudge>; /** 用助手的人：回他的话不写进聊天记录，直接说的话是对助手说的 */ quiet?: boolean } = {}): Promise<boolean> {
  const chat = resolveChatMemoryPeer(event);
  if (!chat || event.tapped !== undefined || event.edited) return false;
  const said = plainText(event);
  const answer = async (text: string) => void (await (quiet ? bot : withHistory(bot)).reply(event, [{ type: 'text', data: { text } }]));
  const pass = (about: About, text: string) => sendTo(bot, chat, about, text).then(answer);

  const quoted = event.content.find((seg) => seg.type === 'reply')?.data as { messageId?: string } | undefined;
  // QQ 也会带上引用，但认不出引用的是哪条提醒，往下按“回复：…”处理
  if (quoted?.messageId && canQuote(bot.platform)) {
    const about = await readKv<About>(keyOf(bot.id, chat, quoted.messageId));
    if (!about) return false;
    await pass(about, said);
    return true;
  }
  if (chat.peerType !== 'contact') return false;
  const command = (quiet ? STRICT_COMMAND : COMMAND).exec(said)?.[1].trim();
  // 平常的消息不多查：刚收到过提醒的人才可能是在回客人
  const digit = /^[1-9]$/.test(said) ? Number(said) : 0;
  if (digit) {
    const held = await readKv<Held>(heldKey(bot.id, chat));
    const about = held?.to[digit - 1];
    if (!held || !about) return false;
    await forgetHeld(bot.id, chat);
    await pass(about, held.text);
    return true;
  }
  const nudge = await (peeked ?? peekNudge(bot, event));
  // 问过发给谁，他却说起别的：那句就不发了，免得后面随口的一个数字把它发出去
  if (nudge === 'held') await forgetHeld(bot.id, chat);
  if (command === undefined && (quiet || nudge !== 'told')) return false;
  const to = (await readKv<About[]>(recentKey(bot.id, chat))) ?? [];
  if (!to.length) return false;
  await getKvRedis().del(nudgeKey(bot.id, chat)).catch(() => undefined);
  if (command && to.length === 1) {
    await pass(to[0], command);
    return true;
  }
  const text = command ?? said;
  const zh = /\p{Script=Han}/u.test(`${text}${to[0].name}`);
  if (!text) {
    await answer(ONLY_TEXT[zh ? 'zh' : 'en']);
    return true;
  }
  await getKvRedis().set(heldKey(bot.id, chat), JSON.stringify({ text, to } satisfies Held), { ex: HELD_SEC });
  await getKvRedis().set(nudgeKey(bot.id, chat), 'held', { ex: HELD_SEC });
  const list = to.length > 1 ? `\n${to.map((x, i) => `${i + 1}. ${x.name}${to.some((y) => y !== x && y.name === x.name) ? ` · ${tailOf(x.peerId)}` : ''}`).join('\n')}` : '';
  await answer(
    zh
      ? to.length > 1 ? `这句还没有发出去。要发给谁？回数字：${list}\n都不是就不用理。` : `这句还没有发出去。要发给${to[0].name}，回“1”；不是就不用理。`
      : to.length > 1 ? `Not sent yet. Who is it for? Answer with a number:${list}\nIgnore this if it’s for nobody.` : `Not sent yet. To send it to ${to[0].name}, answer “1”. Otherwise ignore this.`,
  );
  return true;
}

const forgetHeld = (botId: string, chat: ChatPeer) => Promise.all([heldKey(botId, chat), nudgeKey(botId, chat)].map((key) => getKvRedis().del(key).catch(() => undefined)));

const ONLY_TEXT = { zh: '只能转发文字，请到网页回复。', en: 'Only text can be passed on. Please answer on the website.' };

/** 发给客人，返回要告诉主人的话 */
async function sendTo(bot: Bot, chat: ChatPeer, about: About, text: string): Promise<string> {
  const zh = /\p{Script=Han}/u.test(text + about.name);
  if (!text) return ONLY_TEXT[zh ? 'zh' : 'en'];
  // 客人找的可能是主人的另一个机器人；这期间换了主人或停了，就不发
  let from: Bot | null = bot;
  if (about.botId && about.botId !== bot.id) {
    const config = await storage.getBot(about.botId);
    from = isBotOn(config) && config.ownerId && config.ownerId === bot.ownerId ? (adapterRegistry.get(config.platform)?.getOrCreateBot(config) ?? null) : null;
  }
  if (!from) return zh ? '没有发出去：那个机器人已经停了' : 'Not sent: that bot is off';
  const allowed = await allowBotAction(bot.ownerId || 'global');
  const sent = allowed ? await sendAsOwner(from, about, text) : { success: false, error: zh ? '发得太快了，过一分钟再试' : 'too many messages, try again in a minute' };
  if (!sent.success) return zh ? `没有发出去：${sent.error ?? ''}` : `Not sent: ${sent.error ?? ''}`;
  if (chat.peerType === 'contact') {
    await forgetHeld(bot.id, chat);
    // 回过的不再问“发给谁”
    const left = ((await readKv<About[]>(recentKey(bot.id, chat))) ?? []).filter((x) => !samePerson(x, { botId: bot.id, ...about }));
    await getKvRedis().set(recentKey(bot.id, chat), JSON.stringify(left), { ex: RECENT_SEC }).catch(() => undefined);
  }
  if (about.peerType === 'group') return zh ? '已发到那个群里，群里的人都看得到' : 'Sent to that group. Everyone there can see it';
  return zh ? `已发给${about.name}` : `Sent to ${about.name}`;
}
