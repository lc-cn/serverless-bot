import { randomUUID } from 'node:crypto';
import { adapterRegistry } from '@/core';
import { canPush } from '@/lib/bots/platform-abilities';
import { withExtras, type ReplyButton } from '@/lib/bots/reply-extras';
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
import { chattingKey } from './call-owner';
import { handBack, setAside } from './hand-back';
import { actOf, buttonsFor, isNoticeTap, labelOf, pickOf, readPick, readTap, tappedInChinese, type About, type Act } from './notice-buttons';
import { keyOfPeer, lookOfPeers } from './peer-name';
import { tailOf } from './peer-tail';
import { peerOfTarget, recordBotMessage, withHistory } from './record-history';
import { canKeep, keepReply } from './kept-replies';
import { saveWebReply } from '@/lib/webchat/messages';
import { clearWaiting } from './waiting';

/** 在聊天软件里引用一条提醒回复，就发给提醒里说话的那个人；记这么久 */
const KEEP_SEC = 7 * 24 * 60 * 60;
/** 刚收到过提醒的聊天；这时直接说话，多半是想回客人 */
const NUDGE_SEC = 30 * 60;
/** 最近提醒过的几个人，新的在前。不引用也能回给他们 */
const RECENT = 5;
const RECENT_SEC = 7 * 24 * 60 * 60;
/** 提醒过去这么久才回的，先确认是不是说给他的 */
const SURE_MS = 24 * 60 * 60 * 1000;
/** 回过客人以后，机器人停着的这段时间里他还在和这个人说话 */
const CHATTING_SEC = PAUSE_AFTER_MANUAL_REPLY_MS / 1000;
/** 问了“发给谁”以后，等他回数字 */
const HELD_SEC = 10 * 60;
const nudgeKey = (botId: string, chat: ChatPeer) => `bots:notified:${botId}:${chat.peerId}`;
const recentKey = (botId: string, chat: ChatPeer) => `bots:told-about:${botId}:${chat.peerId}`;
const heldKey = (botId: string, chat: ChatPeer) => `bots:to-pass:${botId}:${chat.peerId}`;
/** 刚回过、机器人还停着的几个人，新的在前 */
const lastKey = (botId: string, chat: ChatPeer) => `bots:last-answered:${botId}:${chat.peerId}`;
const keyOf = (botId: string, chat: ChatPeer, messageId: string) => `bots:notice:${botId}:${chat.peerType}:${chat.peerId}:${messageId}`;
const samePerson = (a: About, b: About) => a.peerType === b.peerType && a.peerId === b.peerId && a.botId === b.botId;
const readKv = async <T>(key: string): Promise<T | null> => {
  const saved = await getKvRedis().get<string | T>(key).catch(() => null);
  return typeof saved === 'string' ? (JSON.parse(saved) as T) : saved;
};

const SAID = 40;

/** 两位客人同时说话时排队改：漏了一位，“回复：…”就会直接发给另一位 */
const changeRecent = (botId: string, chat: ChatPeer, change: (old: About[]) => About[]) => changeList(recentKey(botId, chat), RECENT_SEC, change);

async function changeList(key: string, sec: number, change: (old: About[]) => About[]): Promise<void> {
  const kv = getKvRedis();
  let mine = false;
  for (let i = 0; i < 25 && !mine; i++) {
    if (i) await new Promise((r) => setTimeout(r, 60));
    mine = (await kv.set(`${key}:lock`, 1, { nx: true, ex: 5 }).catch(() => 1)) != null;
  }
  try {
    await kv.set(key, JSON.stringify(change((await readKv<About[]>(key)) ?? [])), { ex: sec });
  } finally {
    if (mine) await kv.del(`${key}:lock`).catch(() => undefined);
  }
}

/** 能知道引用了哪条消息的平台 */
const canQuote = (platform: string) => platform === 'telegram' || platform === 'discord';

/** 提醒发出以后，记住说的是谁。via：发提醒的机器人；botId：客人找的那个 */
export async function rememberNotice(via: Bot, to: SendTarget, sent: SendResult, who: ChatPeer & { name: string; said?: string }, botId = via.id): Promise<void> {
  const chat = peerOfTarget(to);
  // 群里谁都能引用，议论的话不能发给对方，所以只认私聊里的提醒
  if (chat?.peerType !== 'contact' || !sent.success) return;
  // 自己试的时候，通知的人和说话的人是同一个
  if (botId === via.id && chat.peerType === who.peerType && chat.peerId === who.peerId) return;
  const about: About = { peerType: who.peerType, peerId: who.peerId, name: who.name, botId, said: who.said?.slice(0, SAID), at: Date.now(), seen: await shownUntil(botId, who) };
  try {
    const kv = getKvRedis();
    if (canQuote(via.platform) && sent.messageId) await kv.set(keyOf(via.id, chat, sent.messageId), JSON.stringify(about), { ex: KEEP_SEC });
    await changeRecent(via.id, chat, (before) => [about, ...before.filter((x) => !samePerson(x, about))].slice(0, RECENT));
    // 正问着他上一句发给谁、或者等他说要发的话时不改：他说起别的，那句才会作废
    if (!['held', 'aimed'].includes(String(await kv.get(nudgeKey(via.id, chat))))) await kv.set(nudgeKey(via.id, chat), 1, { ex: NUDGE_SEC });
  } catch (e) {
    console.warn('[Chat] remember notice failed', e);
  }
}

/** 提醒用中文还是英文说怎么回 */
const inChinese = async (bot: Pick<Bot, 'id'>, said: string) => /\p{Script=Han}/u.test((await getBotSettings(bot.id).catch(() => null))?.failureReply || said);

/** 提醒下面的按钮，接在提醒的文字后面。发到群里的没有：群里谁都能点。出错时不带按钮，提醒照样要发到 */
export async function noticeButtons(via: Bot, to: SendTarget, who: ChatPeer & { name: string; said?: string }, bot: Pick<Bot, 'id'> = via): Promise<Message> {
  const chat = peerOfTarget(to);
  if (chat?.peerType !== 'contact' || !canPush(via.platform)) return [];
  // 自己试的时候，通知的人和说话的人是同一个
  if (bot.id === via.id && chat.peerType === who.peerType && chat.peerId === who.peerId) return [];
  try {
    const [paused, settings, zh] = await Promise.all([getChatPausedUntil(bot.id, who), getBotSettings(bot.id), inChinese(bot, who.said ?? '')]);
    // 机器人没为他停着、整个关着，或者有人在网页上接手了，就没有“接着答”这回事
    const stopped = who.peerType === 'contact' && paused !== null && paused !== PAUSE_FOREVER && !settings.paused;
    const about: About = { peerType: who.peerType, peerId: who.peerId, name: who.name, botId: bot.id, said: who.said?.slice(0, SAID), at: Date.now(), seen: await shownUntil(bot.id, who) };
    return withExtras([], { buttons: await buttonsFor(via.id, chat.peerId, about, ['reply', ...(stopped ? ['back' as const] : []), 'done'], zh) }, String);
  } catch (e) {
    console.warn('[Chat] notice buttons failed', e);
    return [];
  }
}

/** 提醒末尾说明怎么回。buttons：下面带着按钮 */
export async function howToAnswer(bot: Bot, to: SendTarget['type'], peer: ChatPeer, said: string, { via = bot, buttons = false }: { via?: Bot; buttons?: boolean } = {}): Promise<string> {
  const zh = await inChinese(bot, said);
  const base = getPublicAppUrl();
  const url = base && `${base}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=chat&with=${encodeURIComponent(`${peer.peerType}:${peer.peerId}`)}`;
  if (to !== 'private') return url ? `\n\n${zh ? '在这里回复' : 'Answer here'}：${url}` : '';
  const where = peer.peerType === 'group' ? (zh ? '到那个群里' : 'that group') : zh ? '给对方' : 'them';
  const label = labelOf('reply', zh, peer.peerType);
  // Discord 收不到普通私信，只能点按钮填
  const form = buttons && via.platform === 'discord';
  const how = zh
    ? `${buttons ? `点“${label}”${form ? '，填好' : '再说，或者'}` : ''}${form ? '' : '发“回复：你要说的话”，'}就会发${where}。`
    : form ? `Choose “${label}” and fill in your message, and it goes to ${where}.` : `${buttons ? `Tap “${label}”, or send` : 'Send'} “reply: your message”, and it goes to ${where}.`;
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

type Nudge = 'told' | 'held' | 'aimed' | null;
/** 说话的人刚收到过提醒（told），刚问过他是哪位（held），或者点了“回他”、正等他说（aimed）。每条消息都要查，可以先开始读，再交给 passAnswer */
export async function peekNudge(bot: Pick<Bot, 'id' | 'platform'>, event: MessageEvent): Promise<Nudge> {
  const chat = resolveChatMemoryPeer(event);
  if (chat?.peerType !== 'contact') return null;
  const found = await getKvRedis().get(nudgeKey(bot.id, chat)).catch(() => null);
  return found === 'held' || found === 'aimed' ? found : found ? 'told' : null;
}

/** “回复：可以，给他便宜 20” */
const COMMAND = /^(?:回复|回他|回她|reply)(?:\s*[:：]\s*|\s+)([\s\S]+)$/i;
/** 对助手说“回复 王总的邮件”是让它记事，写了冒号的才是回客人 */
const STRICT_COMMAND = /^(?:回复|回他|回她|reply)\s*[:：]\s*([\s\S]+)$/i;
const isRecent = (x: About) => (x.at ?? 0) > Date.now() - CHATTING_SEC * 1000;
/** 等着他选是哪位；act：选好以后要做的，没有就是把 text 发过去。点了“回他”时只有一位，text 是空的 */
type Held = { /** 问的是哪一次 */ id: string; text: string; to: About[]; act?: Act; at?: number };
/** 要告诉主人的话。about：说的是哪位客人，引用这句也能回给他 */
type Said = { text: string; buttons?: ReplyButton[]; about?: About };
const CANCEL = /^(?:取消|算了|cancel)[。.!！]?$/i;
/** 只有一位时，代替数字的按钮 */
const SEND_IT = /^(?:发给他|send it)$/i;

/** 只有文字才转得过去；只发其中的文字会让人以为图片也发到了 */
const plainText = (event: MessageEvent) => (event.content.every((seg) => ['reply', 'text', 'at'].includes(seg.type)) ? messageTextFromMessageEvent(event).trim() : '');

/**
 * 收到提醒的人要回客人：引用提醒、发“回复 …”，或者直接说了、再回数字确认。
 * 把话发给对方，再告诉说话的人发到了没有。和提醒无关时返回 false
 */
export async function passAnswer(bot: Bot, event: MessageEvent, { peeked, quiet }: { peeked?: Promise<Nudge>; /** 用助手的人：回他的话不写进聊天记录，直接说的话是对助手说的 */ quiet?: boolean } = {}): Promise<boolean> {
  const chat = resolveChatMemoryPeer(event);
  if (!chat || event.edited) return false;
  const answer = async (to: Said | string) => {
    const { text, buttons = [], about }: Said = typeof to === 'string' ? { text: to } : to;
    const sent = await (quiet ? bot : withHistory(bot)).reply(event, withExtras([{ type: 'text', data: { text } }], { buttons }, String));
    // Discord 上没有“回他”的那些话，下面是平常的“继续说”，填的是对机器人说的
    if (about && canQuote(bot.platform) && (bot.platform !== 'discord' || buttons.some((b) => b.asks)) && sent.success && sent.messageId) await getKvRedis().set(keyOf(bot.id, chat, sent.messageId), JSON.stringify(about), { ex: KEEP_SEC }).catch(() => undefined);
  };
  const named = async (about: About) => (await withNames(bot, [about]))[0];
  const pass = async (about: About, text: string) => answer(await sendTo(bot, chat, await named(about), text));
  const act = async (what: Act, about: About) => {
    if (what === 'back') return answer(await giveBack(bot, chat, [about]));
    return answer(await (what === 'done' ? letGo : aim)(bot, chat, await named(about)));
  };
  /** 选好了是哪位 */
  const choose = async (held: Held, about: About) => {
    await forgetHeld(bot.id, chat);
    await (held.act ? act(held.act, about) : pass(about, held.text));
    return true;
  };
  /** 点了“回他”却去做别的：后面的话就不发给客人了 */
  const disarm = async () => {
    if (chat.peerType === 'contact' && (await (peeked ?? peekNudge(bot, event))) === 'aimed') await forgetHeld(bot.id, chat);
    return false;
  };
  if (event.tapped !== undefined) {
    if (!isNoticeTap(event.tapped)) return disarm();
    const zh = tappedInChinese(event.tapped);
    const pick = chat.peerType === 'contact' ? readPick(event.tapped) : null;
    if (pick) {
      // 连点了两次“回他”，点的是前一个“取消”，也是不想发了
      if (pick.choice === 'cancel' && (await peekNudge(bot, event)) === 'aimed') {
        await forgetHeld(bot.id, chat);
        await answer(zh ? '好，没有发。' : 'OK, nothing was sent.');
        return true;
      }
      const held = await readKv<Held>(heldKey(bot.id, chat));
      const about = held?.id === pick.askId ? held.to[pick.choice === 'cancel' ? 0 : Number(pick.choice) - 1] : undefined;
      if (held && about && pick.choice !== 'cancel') return choose(held, about);
      if (about) await forgetHeld(bot.id, chat);
      await answer(about ? (zh ? '好，没有发。' : 'OK, nothing was sent.') : zh ? '这个按钮用过或者过期了，这次没有再发。' : 'This button was already used or has expired. Nothing more was sent.');
      return true;
    }
    const found = chat.peerType === 'contact' ? await readTap(bot.id, chat.peerId, event.tapped) : null;
    // 点了别的，刚才问的就不算了
    if (found) {
      await forgetHeld(bot.id, chat);
      await act(found.act, found.about);
    } else await answer(zh ? '这个按钮过期了，请到网页的“会话”里处理。' : 'This button has expired. Please use Chats on the website.');
    return true;
  }
  const said = plainText(event);

  const quoted = event.content.find((seg) => seg.type === 'reply')?.data as { messageId?: string } | undefined;
  // QQ 也会带上引用，但认不出引用的是哪条提醒，往下按“回复：…”处理
  if (quoted?.messageId && canQuote(bot.platform)) {
    const about = await readKv<About>(keyOf(bot.id, chat, quoted.messageId));
    // 引用的是哪位就是哪位，前面点的“回他”不算了
    await disarm();
    if (!about) return false;
    // 引用着说“接着答”这些，是按钮的意思，不是要发给他的话
    const word = actOf(said);
    if (word) await act(word, about);
    else await pass(about, said);
    return true;
  }
  if (chat.peerType !== 'contact') return false;
  const command = (quiet ? STRICT_COMMAND : COMMAND).exec(said)?.[1].trim();
  const word = actOf(said);
  const nudge = await (peeked ?? peekNudge(bot, event));
  /** 记下问的是什么，等他选 */
  const ask = async (question: Omit<Held, 'id'>) => {
    const held: Held = { id: randomUUID(), ...question };
    await getKvRedis().set(heldKey(bot.id, chat), JSON.stringify(held), { ex: HELD_SEC });
    await getKvRedis().set(nudgeKey(bot.id, chat), 'held', { ex: HELD_SEC });
    await answer(whichOne(held));
  };
  if (nudge === 'aimed') {
    const held = await readKv<Held>(heldKey(bot.id, chat));
    const about = held?.to[0];
    // 同时来了两句，只有先到的那句是给客人的
    const mine = !said || !held || (await getKvRedis().set(`bots:aim-used:${held.id}`, 1, { nx: true, ex: HELD_SEC })) != null;
    if (about && mine && !said.startsWith('/')) {
      if (!said) {
        await answer(ONLY_TEXT[isZh(about) ? 'zh' : 'en']);
        return true;
      }
      if (CANCEL.test(said)) {
        await forgetHeld(bot.id, chat);
        await answer(isZh(about) ? '好，没有发。' : 'OK, nothing was sent.');
        return true;
      }
      if (word) {
        await forgetHeld(bot.id, chat);
        await act(word, about);
        return true;
      }
      const text = STRICT_COMMAND.exec(said)?.[1].trim() ?? said;
      // 等他说的时候又有别人来找：他看到的可能是后来那条。转来的是别人写的，也先问一句
      const since = ((await readKv<About[]>(recentKey(bot.id, chat))) ?? []).filter((x) => (x.at ?? 0) > (held.at ?? 0) && !samePerson(x, about));
      if (since.length || event.forwarded) await ask({ text, to: await withNames(bot, [about, ...since]) });
      else {
        // 先放开再发：发的时候他可能又点了别人的“回他”
        await forgetHeld(bot.id, chat);
        const told = await sendTo(bot, chat, await named(about), text).catch((e): Said => {
          // 抛出去的话平台会再送来一次，那时就成了对机器人说的
          console.warn('[Chat] pass answer failed', e);
          return { text: isZh(about) ? '出错了，可能没有发出去，请到网页的“会话”里看一眼。' : 'Something went wrong and this may not have been sent. Please check Chats on the website.' };
        });
        await answer(told);
      }
      return true;
    }
    if (about && mine) await forgetHeld(bot.id, chat);
  }
  // 平常的消息不多查：刚收到过提醒的人才可能是在回客人
  const digit = /^[1-9]$/.test(said) ? Number(said) : SEND_IT.test(said) ? 1 : 0;
  if (digit) {
    const held = await readKv<Held>(heldKey(bot.id, chat));
    const about = held?.to[digit - 1];
    if (!held || !about || (SEND_IT.test(said) && held.to.length > 1)) return false;
    return choose(held, about);
  }
  if (word) {
    const [recent, last] = await Promise.all([readKv<About[]>(recentKey(bot.id, chat)), readKv<About[]>(lastKey(bot.id, chat))]);
    const answered = last?.filter(isRecent) ?? [];
    const stopped = word === 'back' ? await onlyStopped(bot, recent ?? []) : [];
    // 还有刚提醒过、没回的人也停着时，说不清是哪位，往下问
    if (word === 'back' && answered.length && stopped.every((x) => answered.some((y) => samePerson(x, y)))) {
      if (nudge === 'held') await forgetHeld(bot.id, chat);
      await answer(await giveBack(bot, chat, answered));
      return true;
    }
    // 从来没有提醒过他：和客人无关
    if (!recent) return false;
    // 刚才问着发给谁的那句不发了
    if (nudge === 'held') await forgetHeld(bot.id, chat);
    const first = word === 'back' ? stopped : recent;
    const waiting = [...first, ...answered.filter((x) => !first.some((y) => samePerson(x, y)))].slice(0, 9);
    if (waiting.length === 1) await act(word, waiting[0]);
    else if (waiting.length) await ask({ text: '', to: await withNames(bot, waiting), act: word });
    else if (word === 'back') return false;
    else await answer(/\p{Script=Han}/u.test(said) ? '最近没有在等你回的人。' : 'Nobody is waiting for you right now.');
    return true;
  }
  // 问发给谁时，直接说了名字也行
  if (nudge === 'held' && said && command === undefined) {
    const held = await readKv<Held>(heldKey(bot.id, chat));
    const name = said.toLowerCase();
    const found = held?.to.filter((x) => x.name.toLowerCase() === name || (name.length === 4 && tailOf(x.peerId).toLowerCase() === name)) ?? [];
    if (held && found.length === 1) return choose(held, found[0]);
  }
  // 问过发给谁，他却说起别的：那句就不发了，免得后面随口的一个数字把它发出去
  if (nudge === 'held') await forgetHeld(bot.id, chat);
  if (command === undefined && (quiet || nudge !== 'told')) return false;
  const [recent, last] = await Promise.all([readKv<About[]>(recentKey(bot.id, chat)), readKv<About[]>(lastKey(bot.id, chat))]);
  // 刚回过的那位也算：可能还没说完
  const to = await withNames(bot, [...(recent ?? []), ...(last ?? []).filter((x) => isRecent(x) && !recent?.some((y) => samePerson(x, y)))].slice(0, 9));
  if (!to.length) {
    // 提醒过、都回过了或者太久了：写明了“回复：”的，一定要让他知道没发出去
    if (!recent || !STRICT_COMMAND.test(said)) return false;
    await answer(/\p{Script=Han}/u.test(said) ? '没有发出去：最近没有在等你回的人。要主动找谁，请到网页的“会话”里发。' : 'Not sent: nobody is waiting for you right now. To write to someone first, use Chats on the website.');
    return true;
  }
  await getKvRedis().del(nudgeKey(bot.id, chat)).catch(() => undefined);
  if (command && to.length === 1 && Date.now() - (to[0].at ?? Date.now()) < SURE_MS) {
    await pass(to[0], command);
    return true;
  }
  const text = command ?? said;
  const zh = /\p{Script=Han}/u.test(`${text}${to[0].name}`);
  if (!text) {
    await answer(ONLY_TEXT[zh ? 'zh' : 'en']);
    return true;
  }
  await ask({ text, to });
  return true;
}

const isZh = (about: About) => /\p{Script=Han}/u.test(about.name + (about.said ?? '')) || !/[a-z]{3}/i.test(about.said ?? '');

/** 问是哪位。下面带着数字按钮，回数字也行 */
function whichOne({ id, text, to, act }: Held): Said {
  const zh = text ? /\p{Script=Han}/u.test(`${text}${to[0].name}`) : isZh(to[0]);
  const quote = ({ said: words }: About) => (words ? (zh ? `（说：${words}）` : ` (said: ${words})`) : '');
  const list = to.map((x, i) => `${i + 1}. ${x.name}${to.some((y) => y !== x && y.name === x.name) ? ` · ${tailOf(x.peerId)}` : ''}${quote(x)}`).join('\n');
  const buttons = to.length > 1 ? to.map((_, i) => ({ text: String(i + 1), data: pickOf(id, String(i + 1), zh) })) : [{ text: zh ? '发给他' : 'Send it', data: pickOf(id, '1', zh) }];
  if (act) return { text: zh ? `“${labelOf(act, zh)}”是说哪位？\n${list}` : `“${labelOf(act, zh)}”: which one?\n${list}`, buttons };
  return {
    text: zh
      ? to.length > 1 ? `这句还没有发出去。要发给谁？点数字：\n${list}\n都不是就不用理。` : `这句还没有发出去。要发给${to[0].name}${quote(to[0])}，点“发给他”；不是就不用理。`
      : to.length > 1 ? `Not sent yet. Who is it for? Tap a number:\n${list}\nIgnore this if it’s for nobody.` : `Not sent yet. To send it to ${to[0].name}${quote(to[0])}, tap “Send it”. Otherwise ignore this.`,
    buttons,
  };
}

/** 机器人为他停着的那几位 */
async function onlyStopped(bot: Bot, list: About[]): Promise<About[]> {
  const until = await Promise.all(list.map((x) => (x.peerType === 'contact' ? getChatPausedUntil(x.botId ?? bot.id, x).catch(() => null) : null)));
  return list.filter((_, i) => until[i] !== null);
}

/** 点了“回他”：下一句话发给他 */
async function aim(bot: Bot, chat: ChatPeer, about: About): Promise<Said> {
  const zh = isZh(about);
  const buttons = await buttonsFor(bot.id, chat.peerId, about, ['reply'], zh);
  if (bot.platform === 'discord') return { text: zh ? `点“${buttons[0].text}”，填好就发给${about.name}。` : `Choose “${buttons[0].text}” and fill in your message to ${about.name}.`, buttons, about };
  const id = randomUUID();
  await getKvRedis().set(heldKey(bot.id, chat), JSON.stringify({ id, text: '', to: [about], at: Date.now() } satisfies Held), { ex: HELD_SEC });
  await getKvRedis().set(nudgeKey(bot.id, chat), 'aimed', { ex: HELD_SEC });
  const group = about.peerType === 'group';
  return {
    text: zh ? `请说，你的下一句话会${group ? '发到那个群里，群里的人都看得到' : `发给${about.name}`}。10 分钟内有效。` : `Go ahead: your next message goes to ${group ? 'that group, where everyone can see it' : about.name}. Valid for 10 minutes.`,
    buttons: [{ text: zh ? '取消' : 'Cancel', data: pickOf(id, 'cancel', zh) }],
    about,
  };
}

/** 点了“不用回了” */
async function letGo(bot: Bot, chat: ChatPeer, who: About): Promise<Said> {
  let about = who;
  const zh = isZh(about);
  const from = await botOfAbout(bot, about);
  if (!from) return { text: zh ? '没有改：那个机器人已经停了' : 'Nothing changed: that bot is off' };
  const again = (acts: Act[]) => buttonsFor(bot.id, chat.peerId, { ...about, botId: from.id, at: Date.now() }, acts, zh);
  // 提醒以后他又说了话，主人可能还没看到
  const newer = about.peerType === 'contact' ? await saidSince(from, about).catch(() => 'unknown' as const) : null;
  if (newer === 'unknown') return { text: zh ? '刚才没弄成，请再点一次。' : 'That did not work. Please try again.', buttons: await buttonsFor(bot.id, chat.peerId, about, ['reply', 'done'], zh), about };
  if (newer) {
    about = { ...about, botId: from.id, said: newer.text.slice(0, SAID), seen: newer.at };
    await changeRecent(bot.id, chat, (old) => [{ ...about, at: Date.now() }, ...old.filter((x) => !samePerson({ ...x, botId: x.botId ?? bot.id }, about))].slice(0, RECENT));
    return {
      text: zh ? `${about.name}后来又说了：${newer.text}\n还在等你回。真的不用回，就再点一次“不用回了”。` : `${about.name} has since said: ${newer.text}\nThis still waits for you. If no reply is needed, tap “Skip reply” again.`,
      buttons: await again(['reply', 'done']),
      about,
    };
  }
  const resumed = await setAside(from.id, about, { keepTaken: true });
  await Promise.all([
    changeRecent(bot.id, chat, (old) => old.filter((x) => !samePerson(x, { botId: bot.id, ...about }))),
    changeList(lastKey(bot.id, chat), CHATTING_SEC, (old) => old.filter((x) => !samePerson(x, { ...about, botId: from.id }))),
  ]).catch((e) => console.warn('[Chat] forget notice failed', e));
  if (about.peerType === 'group') return { text: zh ? '好，群里这件事不用回了。' : 'OK, no reply needed in that group.' };
  const then = resumed && !(await isOff(from.id)) ? (zh ? '他再说话由机器人答。' : ' The bot answers them from now on.') : '';
  return { text: zh ? `好，${about.name}不用回了。${then}` : `OK, no reply needed for ${about.name}.${then}`, buttons: await again(['reply']), about };
}

const isOff = async (botId: string) => Boolean((await getBotSettings(botId).catch(() => null))?.paused);

/** 提醒以后他说的最后一句 */
async function saidSince(from: Pick<Bot, 'id'>, { peerId, at, seen = at }: About): Promise<{ text: string; at: number } | null> {
  if (!seen) return null;
  const [row] = await latestSaid(from.id, peerId, 1);
  const time = row ? Date.parse(row.created_at) : 0;
  return time > seen ? { text: row.content.slice(0, 200), at: time } : null;
}

const latestSaid = (botId: string, peerId: string, count: number) =>
  db.query<{ content: string; created_at: string }>("SELECT content, created_at FROM messages WHERE bot_id = ? AND peer_type = 'contact' AND peer_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT ?", [botId, peerId, count]);

/** 提醒里写了他到什么时候为止的话。AI 答得慢，提醒发出前他可能又说了一句，那句主人没看到 */
async function shownUntil(botId: string, { peerType, peerId, said = '' }: ChatPeer & { said?: string }): Promise<number> {
  const rows = peerType === 'contact' ? await latestSaid(botId, peerId, 10).catch(() => []) : [];
  // 资料问齐了的提醒是一行一项，最后一句是其中一项
  const items = said.split('\n').map((x) => x.replace(/^[^：:]*[：:]\s*/, '').trim());
  const shown = rows.find((x) => x.content.trim() === said.trim() || (said.length >= 20 && x.content.startsWith(said))) ?? rows.find((x) => x.content.trim() && items.includes(x.content.trim()));
  return shown ? Date.parse(shown.created_at) : Date.now();
}

const forgetHeld = (botId: string, chat: ChatPeer) => Promise.all([heldKey(botId, chat), nudgeKey(botId, chat)].map((key) => getKvRedis().del(key).catch(() => undefined)));

const ONLY_TEXT = { zh: '只能转发文字，请到网页回复。', en: 'Only text can be passed on. Please answer on the website.' };

/** 客人找的那个机器人，可能是主人的另一个；这期间换了主人或停了，就没有了 */
async function botOfAbout(bot: Bot, about: About): Promise<Bot | null> {
  if (!about.botId || about.botId === bot.id) return bot;
  const config = await storage.getBot(about.botId);
  return isBotOn(config) && config.ownerId && config.ownerId === bot.ownerId ? (adapterRegistry.get(config.platform)?.getOrCreateBot(config) ?? null) : null;
}

/** 提醒以后他可能留了称呼，主人也可能改了备注，用现在的名字 */
async function withNames(bot: Bot, list: About[]): Promise<About[]> {
  return Promise.all(
    list.map(async (x) => {
      if (x.peerType !== 'contact') return x;
      try {
        const from = await botOfAbout(bot, x);
        return from ? { ...x, name: await nameForOwner(from, x, x.name, x.said ?? '') } : x;
      } catch {
        return x;
      }
    }),
  );
}

/** 主人看的名字：备注、昵称、客人留的称呼，都没有时是“网页访客 · 末四位” */
export async function nameForOwner(bot: Pick<Bot, 'id' | 'platform'>, peer: ChatPeer, name: string, said: string): Promise<string> {
  const key = { type: peer.peerType, id: peer.peerId };
  const looks = await lookOfPeers(bot, [{ ...key, name }], /\p{Script=Han}/u.test(name + said) || !/[a-z]{3}/i.test(said) ? 'zh-CN' : 'en').catch(() => null);
  return looks?.get(keyOfPeer(key))?.name ?? name;
}

/** “接着答”：他和客人说完了，机器人不用等满一小时。交还最近回过的那位，别的还由他回 */
async function giveBack(bot: Bot, chat: ChatPeer, list: About[]): Promise<Said> {
  const [first, ...rest] = await withNames(bot, list);
  const said = await giveOneBack(bot, chat, first);
  if (!rest.length) return said;
  const zh = /\p{Script=Han}/u.test(said.text);
  // 话里先说要再发“接着答”，按钮就不再重复放别的
  return { text: said.text + (zh ? `\n还由你回的：${rest.map((x) => x.name).join('、')}。再发一次“接着答”，就交还下一位。` : `\nStill with you: ${rest.map((x) => x.name).join(', ')}. Send “resume” again for the next one.`), buttons: [{ text: labelOf('back', zh) }] };
}

async function giveOneBack(bot: Bot, chat: ChatPeer, about: About): Promise<Said> {
  const from = await botOfAbout(bot, about);
  const zh = isZh(about);
  if (!from) return { text: zh ? '没有交还：那个机器人已经停了' : 'Nothing changed: that bot is off' };
  if (await isOff(from.id)) return { text: zh ? '没有交还：机器人现在整个停着，要先到网页上打开它。' : 'Nothing changed: the bot is paused. Turn it on on the website first.' };
  await changeList(lastKey(bot.id, chat), CHATTING_SEC, (old) => old.filter((x) => !samePerson(x, { ...about, botId: from.id }))).catch(() => undefined);
  // 一直停着的是有人在网页上点了接手，也可能是同事
  if ((await getChatPausedUntil(from.id, about)) === PAUSE_FOREVER) return { text: zh ? `没有交还：有人在网页上接手了${about.name}，要交还请到“会话”里点。` : `Nothing changed: someone took over ${about.name} on the website. Hand it back under Chats.` };
  const unanswered = await handBack(from, about);
  const rest = unanswered ? (zh ? '他刚才说的那句机器人不会补答，还在等你回。' : ' It won’t answer what they just said, so that still waits for you.') : '';
  const buttons = unanswered ? await buttonsFor(bot.id, chat.peerId, { ...about, botId: from.id, at: Date.now() }, ['reply', 'done'], zh) : [];
  return { text: zh ? `好，${about.name}再说话由机器人答。${rest}` : `OK, the bot answers ${about.name} from now on.${rest}`, buttons, about };
}

/** 主人刚在聊天软件里回过这位客人：机器人停着的时候，他接着说的话转过去。转到了返回 true */
export async function passToOwner(bot: Bot, peer: ChatPeer, name: string, said: string): Promise<boolean> {
  const saved = await readKv<{ via: string; to: string }>(chattingKey(bot.id, peer));
  if (!saved || !said) return false;
  const via = await botOfAbout(bot, { ...peer, name, botId: saved.via });
  if (!via || !(await allowBotAction(bot.ownerId || 'global'))) return false;
  const shown = await nameForOwner(bot, peer, name, said);
  const target: SendTarget = { type: 'private', userId: saved.to };
  const buttons = await noticeButtons(via, target, { ...peer, name: shown, said }, bot);
  const sent = await withoutCheck(() => via.sendMessage(target, [{ type: 'text', data: { text: `💬 ${shown}：${said.slice(0, 1200)}${said.length > 1200 ? '……' : ''}` } }, ...buttons]));
  await rememberNotice(via, target, sent, { ...peer, name: shown, said }, bot.id);
  return sent.success;
}

/** 发给客人，返回要告诉主人的话 */
async function sendTo(bot: Bot, chat: ChatPeer, about: About, text: string): Promise<Said> {
  const zh = /\p{Script=Han}/u.test(text + about.name);
  const buttons = (...acts: Act[]) => (chat.peerType === 'contact' ? buttonsFor(bot.id, chat.peerId, { ...about, at: Date.now() }, acts, zh) : Promise.resolve([]));
  if (!text) return { text: ONLY_TEXT[zh ? 'zh' : 'en'], buttons: await buttons('reply'), about };
  const from = await botOfAbout(bot, about);
  if (!from) return { text: zh ? '没有发出去：那个机器人已经停了' : 'Not sent: that bot is off' };
  const allowed = await allowBotAction(bot.ownerId || 'global');
  const sent: Awaited<ReturnType<typeof sendAsOwner>> = allowed ? await sendAsOwner(from, about, text) : { success: false, pausedUntil: null, error: zh ? '发得太快了，过一分钟再试' : 'too many messages, try again in a minute' };
  if (!sent.success) return { text: zh ? `没有发出去：${sent.error ?? ''}` : `Not sent: ${sent.error ?? ''}`, buttons: await buttons('reply'), about };
  if (chat.peerType === 'contact') {
    // 正问着另一句发给谁、或者又点了别人的“回他”时，还留着
    if (!['held', 'aimed'].includes(String(await getKvRedis().get(nudgeKey(bot.id, chat)).catch(() => null)))) await forgetHeld(bot.id, chat);
    // 回过的不再问“发给谁”
    await changeRecent(bot.id, chat, (old) => old.filter((x) => !samePerson(x, { botId: bot.id, ...about }))).catch(() => undefined);
  }
  if (about.peerType === 'group') return { text: zh ? '已发到那个群里，群里的人都看得到' : 'Sent to that group. Everyone there can see it', buttons: await buttons('more'), about };
  const done = zh ? `已发给${about.name}` : `Sent to ${about.name}`;
  if (chat.peerType !== 'contact' || sent.pausedUntil === null || sent.pausedUntil === PAUSE_FOREVER) return { text: done, buttons: await buttons('more'), about };
  // 机器人为他停下了，要说清楚；接着聊的时候不用每句都说
  const kv = getKvRedis();
  const going = await kv.get(chattingKey(from.id, about)).catch(() => null);
  await Promise.all([
    kv.set(chattingKey(from.id, about), JSON.stringify({ via: bot.id, to: chat.peerId }), { ex: CHATTING_SEC }),
    changeList(lastKey(bot.id, chat), CHATTING_SEC, (old) => [{ ...about, botId: from.id, at: Date.now() }, ...old.filter((x) => isRecent(x) && !samePerson(x, { ...about, botId: from.id }))].slice(0, RECENT)),
  ]).catch((e) => console.warn('[Chat] remember chatting failed', e));
  const explained = zh
    ? `${done}。接下来 1 小时他说的话都转给你，机器人先不答。聊完了就点“机器人接着答”。`
    : `${done}. For the next hour the bot stays quiet with them and passes on what they say. Done talking? Tap “Resume bot”.`;
  return { text: going ? done : explained, buttons: await buttons('more', 'back'), about };
}

/** 主人刚在聊天软件里回过他 */
export const isChatting = async (botId: string, peer: ChatPeer): Promise<boolean> => (await getKvRedis().get(chattingKey(botId, peer)).catch(() => null)) != null;
