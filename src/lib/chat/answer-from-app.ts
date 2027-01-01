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
import { chattingKey } from './call-owner';
import { handBack } from './hand-back';
import { keyOfPeer, lookOfPeers } from './peer-name';
import { tailOf } from './peer-tail';
import { peerOfTarget, recordBotMessage, withHistory } from './record-history';
import { canKeep, keepReply } from './kept-replies';
import { saveWebReply } from '@/lib/webchat/messages';
import { clearWaiting } from './waiting';

/** 在聊天软件里引用一条提醒回复，就发给提醒里说话的那个人；记这么久 */
const KEEP_SEC = 7 * 24 * 60 * 60;
/** botId：说话的人找的是哪个机器人，提醒可能是主人另一个机器人发的。以前记下的没有 */
type About = ChatPeer & { name: string; botId?: string; /** 他说的那句，几个人里挑时看得出是谁 */ said?: string; /** 什么时候提醒的 */ at?: number };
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
/** 在那条消息上要做什么。Discord 不把“回复”告诉机器人，要点消息下面的按钮 */
const QUOTE = {
  telegram: { zh: '引用这条消息回复', en: 'Reply to this message' },
  discord: { zh: '点下面的“继续说”回复', en: 'Choose “Reply” below' },
};

/** 提醒发出以后，记住说的是谁。via：发提醒的机器人；botId：客人找的那个 */
export async function rememberNotice(via: Bot, to: SendTarget, sent: SendResult, who: ChatPeer & { name: string; said?: string }, botId = via.id): Promise<void> {
  const chat = peerOfTarget(to);
  // 群里谁都能引用，议论的话不能发给对方，所以只认私聊里的提醒
  if (chat?.peerType !== 'contact' || !sent.success) return;
  // 自己试的时候，通知的人和说话的人是同一个
  if (botId === via.id && chat.peerType === who.peerType && chat.peerId === who.peerId) return;
  const about: About = { peerType: who.peerType, peerId: who.peerId, name: who.name, botId, said: who.said?.slice(0, SAID), at: Date.now() };
  try {
    const kv = getKvRedis();
    if (canQuote(via.platform) && sent.messageId) await kv.set(keyOf(via.id, chat, sent.messageId), JSON.stringify(about), { ex: KEEP_SEC });
    await changeRecent(via.id, chat, (before) => [about, ...before.filter((x) => !samePerson(x, about))].slice(0, RECENT));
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
const isRecent = (x: About) => (x.at ?? 0) > Date.now() - CHATTING_SEC * 1000;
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
  const pass = async (about: About, text: string) => answer(await sendTo(bot, chat, (await withNames(bot, [about]))[0], text));

  const quoted = event.content.find((seg) => seg.type === 'reply')?.data as { messageId?: string } | undefined;
  // QQ 也会带上引用，但认不出引用的是哪条提醒，往下按“回复：…”处理
  if (quoted?.messageId && canQuote(bot.platform)) {
    const about = await readKv<About>(keyOf(bot.id, chat, quoted.messageId));
    if (!about) return false;
    // 引用着说“接着答”，是交还这一位，不是要发给他的话
    if (HAND_BACK.test(said)) await answer(await giveBack(bot, chat, [about]));
    else await pass(about, said);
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
  if (HAND_BACK.test(said)) {
    const last = (await readKv<About[]>(lastKey(bot.id, chat)))?.filter(isRecent) ?? [];
    if (!last.length) return false;
    await answer(await giveBack(bot, chat, last));
    return true;
  }
  const nudge = await (peeked ?? peekNudge(bot, event));
  // 问发给谁时，直接说了名字也行
  if (nudge === 'held' && said && command === undefined) {
    const held = await readKv<Held>(heldKey(bot.id, chat));
    const word = said.toLowerCase();
    const named = held?.to.filter((x) => x.name.toLowerCase() === word || (word.length === 4 && tailOf(x.peerId).toLowerCase() === word)) ?? [];
    if (held && named.length === 1) {
      await forgetHeld(bot.id, chat);
      await pass(named[0], held.text);
      return true;
    }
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
  await getKvRedis().set(heldKey(bot.id, chat), JSON.stringify({ text, to } satisfies Held), { ex: HELD_SEC });
  await getKvRedis().set(nudgeKey(bot.id, chat), 'held', { ex: HELD_SEC });
  const quote = ({ said: words }: About) => (words ? (zh ? `（说：${words}）` : ` (said: ${words})`) : '');
  const list = to.length > 1 ? `\n${to.map((x, i) => `${i + 1}. ${x.name}${to.some((y) => y !== x && y.name === x.name) ? ` · ${tailOf(x.peerId)}` : ''}${quote(x)}`).join('\n')}` : '';
  await answer(
    zh
      ? to.length > 1 ? `这句还没有发出去。要发给谁？回数字：${list}\n都不是就不用理。` : `这句还没有发出去。要发给${to[0].name}${quote(to[0])}，回“1”；不是就不用理。`
      : to.length > 1 ? `Not sent yet. Who is it for? Answer with a number:${list}\nIgnore this if it’s for nobody.` : `Not sent yet. To send it to ${to[0].name}${quote(to[0])}, answer “1”. Otherwise ignore this.`,
  );
  return true;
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

/** “接着答”：他和客人说完了，机器人不用等满一小时 */
const HAND_BACK = /^(?:接着答|继续答|交还|交还给?机器人|让机器人(?:接着|继续)?答|resume)[。.!！]?$/i;

/** 交还最近回过的那位，别的还由他回 */
async function giveBack(bot: Bot, chat: ChatPeer, list: About[]): Promise<string> {
  const [first, ...rest] = await withNames(bot, list);
  const said = await giveOneBack(bot, chat, first);
  if (!rest.length) return said;
  const zh = /\p{Script=Han}/u.test(said);
  return said + (zh ? `\n还由你回的：${rest.map((x) => x.name).join('、')}。再发一次“接着答”，就交还下一位。` : `\nStill with you: ${rest.map((x) => x.name).join(', ')}. Send “resume” again for the next one.`);
}

async function giveOneBack(bot: Bot, chat: ChatPeer, about: About): Promise<string> {
  const from = await botOfAbout(bot, about);
  const zh = /\p{Script=Han}/u.test(about.name + (about.said ?? '')) || !/[a-z]{3}/i.test(about.said ?? '');
  if (!from) return zh ? '没有交还：那个机器人已经停了' : 'Nothing changed: that bot is off';
  await changeList(lastKey(bot.id, chat), CHATTING_SEC, (old) => old.filter((x) => !samePerson(x, { ...about, botId: from.id }))).catch(() => undefined);
  // 一直停着的是有人在网页上点了接手，也可能是同事
  if ((await getChatPausedUntil(from.id, about)) === PAUSE_FOREVER) return zh ? `没有交还：有人在网页上接手了${about.name}，要交还请到“会话”里点。` : `Nothing changed: someone took over ${about.name} on the website. Hand it back under Chats.`;
  const unanswered = await handBack(from, about);
  const rest = unanswered ? (zh ? '他刚才说的那句机器人不会补答，还在等你回。' : ' It won’t answer what they just said, so that still waits for you.') : '';
  return zh ? `好，${about.name}再说话由机器人答。${rest}` : `OK, the bot answers ${about.name} from now on.${rest}`;
}

/** 主人刚在聊天软件里回过这位客人：机器人停着的时候，他接着说的话转过去。转到了返回 true */
export async function passToOwner(bot: Bot, peer: ChatPeer, name: string, said: string): Promise<boolean> {
  const saved = await readKv<{ via: string; to: string }>(chattingKey(bot.id, peer));
  if (!saved || !said) return false;
  const via = await botOfAbout(bot, { ...peer, name, botId: saved.via });
  if (!via || !(await allowBotAction(bot.ownerId || 'global'))) return false;
  const shown = await nameForOwner(bot, peer, name, said);
  const target: SendTarget = { type: 'private', userId: saved.to };
  const sent = await withoutCheck(() => via.sendMessage(target, [{ type: 'text', data: { text: `💬 ${shown}：${said.slice(0, 1200)}${said.length > 1200 ? '……' : ''}` } }]));
  await rememberNotice(via, target, sent, { ...peer, name: shown, said }, bot.id);
  return sent.success;
}

/** 发给客人，返回要告诉主人的话 */
async function sendTo(bot: Bot, chat: ChatPeer, about: About, text: string): Promise<string> {
  const zh = /\p{Script=Han}/u.test(text + about.name);
  if (!text) return ONLY_TEXT[zh ? 'zh' : 'en'];
  const from = await botOfAbout(bot, about);
  if (!from) return zh ? '没有发出去：那个机器人已经停了' : 'Not sent: that bot is off';
  const allowed = await allowBotAction(bot.ownerId || 'global');
  const sent: Awaited<ReturnType<typeof sendAsOwner>> = allowed ? await sendAsOwner(from, about, text) : { success: false, pausedUntil: null, error: zh ? '发得太快了，过一分钟再试' : 'too many messages, try again in a minute' };
  if (!sent.success) return zh ? `没有发出去：${sent.error ?? ''}` : `Not sent: ${sent.error ?? ''}`;
  if (chat.peerType === 'contact') {
    // 正问着另一句发给谁时，那句还留着等他选
    if ((await getKvRedis().get(nudgeKey(bot.id, chat)).catch(() => null)) !== 'held') await forgetHeld(bot.id, chat);
    // 回过的不再问“发给谁”
    await changeRecent(bot.id, chat, (old) => old.filter((x) => !samePerson(x, { botId: bot.id, ...about }))).catch(() => undefined);
  }
  if (about.peerType === 'group') return zh ? '已发到那个群里，群里的人都看得到' : 'Sent to that group. Everyone there can see it';
  const done = zh ? `已发给${about.name}` : `Sent to ${about.name}`;
  if (chat.peerType !== 'contact' || sent.pausedUntil === null || sent.pausedUntil === PAUSE_FOREVER) return done;
  // 机器人为他停下了，要说清楚；接着聊的时候不用每句都说
  const kv = getKvRedis();
  const going = await kv.get(chattingKey(from.id, about)).catch(() => null);
  await Promise.all([
    kv.set(chattingKey(from.id, about), JSON.stringify({ via: bot.id, to: chat.peerId }), { ex: CHATTING_SEC }),
    changeList(lastKey(bot.id, chat), CHATTING_SEC, (old) => [{ ...about, botId: from.id, at: Date.now() }, ...old.filter((x) => isRecent(x) && !samePerson(x, { ...about, botId: from.id }))].slice(0, RECENT)),
  ]).catch((e) => console.warn('[Chat] remember chatting failed', e));
  if (going) return done;
  return zh
    ? `${done}。接下来 1 小时他说的话都转给你，机器人先不答。聊完了想让它马上接着答，发“接着答”。`
    : `${done}. For the next hour the bot stays quiet with them and passes on what they say. Done talking? Send “resume” and it answers again.`;
}

/** 主人刚在聊天软件里回过他 */
export const isChatting = async (botId: string, peer: ChatPeer): Promise<boolean> => (await getKvRedis().get(chattingKey(botId, peer)).catch(() => null)) != null;
