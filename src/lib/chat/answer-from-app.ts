import { withoutCheck } from '@/lib/groups/outgoing';
import type { Bot } from '@/core/bot';
import { getBotSettings, getChatPausedUntil, PAUSE_AFTER_MANUAL_REPLY_MS, pauseChat, type ChatPeer } from '@/lib/bots/bot-settings';
import { db, getKvRedis } from '@/lib/data-layer';
import { allowBotAction } from '@/lib/security/rate-limit';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { Message, MessageEvent, NoticeEvent, SendResult, SendTarget } from '@/types';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from './chat-memory-peer';
import { peerOfTarget, recordBotMessage, withHistory } from './record-history';
import { canKeep, keepReply } from './kept-replies';
import { saveWebReply } from '@/lib/webchat/messages';
import { clearWaiting } from './waiting';

/** 在聊天软件里引用一条提醒回复，就发给提醒里说话的那个人；记这么久 */
const KEEP_SEC = 7 * 24 * 60 * 60;
type About = ChatPeer & { name: string };
/** 刚收到过提醒的聊天；这时直接说话，多半是忘了引用 */
const NUDGE_SEC = 30 * 60;
const nudgeKey = (botId: string, chat: ChatPeer) => `bots:notified:${botId}:${chat.peerId}`;
const keyOf = (botId: string, chat: ChatPeer, messageId: string) => `bots:notice:${botId}:${chat.peerType}:${chat.peerId}:${messageId}`;

/** 能知道引用了哪条消息的平台 */
const canQuote = (platform: string) => platform === 'telegram' || platform === 'discord';
/** 在那条消息上要做什么。Discord 不把“回复”告诉机器人，要点消息下面的按钮 */
const QUOTE = {
  telegram: { zh: '引用这条消息回复', en: 'Reply to this message', again: '请引用那条提醒再说一次', againEn: 'reply to that notification' },
  discord: { zh: '点下面的“继续说”回复', en: 'Choose “Reply” below', again: '请点那条提醒下面的“继续说”再说一次', againEn: 'choose “Reply” under that notification' },
};
const quoteWords = (platform: string) => QUOTE[platform === 'discord' ? 'discord' : 'telegram'];

/** 提醒发出以后，记住说的是谁 */
export async function rememberNotice(bot: Bot, to: SendTarget, sent: SendResult, about: About): Promise<void> {
  const chat = peerOfTarget(to);
  // 群里谁都能引用，议论的话不能发给对方，所以只认私聊里的提醒
  if (!canQuote(bot.platform) || chat?.peerType !== 'contact' || !sent.success || !sent.messageId) return;
  // 自己试的时候，通知的人和说话的人是同一个
  if (chat.peerType === about.peerType && chat.peerId === about.peerId) return;
  try {
    await getKvRedis().set(keyOf(bot.id, chat, sent.messageId), JSON.stringify(about), { ex: KEEP_SEC });
    await getKvRedis().set(nudgeKey(bot.id, chat), about.name, { ex: NUDGE_SEC });
  } catch (e) {
    console.warn('[Chat] remember notice failed', e);
  }
}

/** 提醒末尾说明在哪里回：直接在这个聊天里说话，对方是看不到的 */
export async function howToAnswer(bot: Bot, to: SendTarget['type'], peer: ChatPeer, said: string): Promise<string> {
  const settings = await getBotSettings(bot.id).catch(() => null);
  const zh = /\p{Script=Han}/u.test(settings?.failureReply || said);
  const base = getPublicAppUrl();
  const url = base && `${base}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=chat&with=${encodeURIComponent(`${peer.peerType}:${peer.peerId}`)}`;
  if (canQuote(bot.platform) && to === 'private') {
    const group = peer.peerType === 'group';
    return zh ? `\n\n${quoteWords(bot.platform).zh}，就会发${group ? '到那个群里' : '给对方'}。${url ? `也可以打开：${url}` : ''}` : `\n\n${quoteWords(bot.platform).en} and it goes to ${group ? 'that group' : 'them'}.${url ? ` Or open: ${url}` : ''}`;
  }
  return url ? `\n\n${zh ? '在这里回复' : 'Answer here'}：${url}` : '';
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
    if (peer.peerType === 'group' || (current && current > until)) return current;
    await pauseChat(botId, peer, until);
    return until;
  } catch (e) {
    console.warn('[Chat] pause auto reply failed', e);
    return null;
  }
}

/** 说话的人刚收到过谁的提醒。每条消息都要查，可以先开始读，再交给 passAnswer */
export async function peekNudge(bot: Pick<Bot, 'id' | 'platform'>, event: MessageEvent): Promise<string | null> {
  const chat = resolveChatMemoryPeer(event);
  if (chat?.peerType !== 'contact' || !canQuote(bot.platform)) return null;
  return getKvRedis().get<string>(nudgeKey(bot.id, chat)).catch(() => null);
}

/** 刚收到提醒、没引用就说话：对方看不到，提醒一次 */
async function nudge(bot: Bot, event: MessageEvent, chat: ChatPeer, peeked = peekNudge(bot, event)): Promise<boolean> {
  const name = await peeked;
  if (!name) return false;
  await getKvRedis().del(nudgeKey(bot.id, chat)).catch(() => undefined);
  const zh = /\p{Script=Han}/u.test(`${messageTextFromMessageEvent(event)}${name}`);
  const say = zh
    ? `这句话没有发给任何人。要回客人，${quoteWords(bot.platform).again}。想试试机器人，就再发一遍。`
    : `This wasn’t sent to anyone. To answer a customer, ${quoteWords(bot.platform).againEn}. To test the bot, send it again.`;
  await withHistory(bot).reply(event, [{ type: 'text', data: { text: say } }]);
  return true;
}

/** 引用了一条提醒：把这句话发给对方，再告诉说话的人发到了没有。不是引用提醒时返回 false */
export async function passAnswer(bot: Bot, event: MessageEvent, { peeked, quiet }: { peeked?: Promise<string | null>; /** 用助手的人：回他的话不写进聊天记录，没引用时也不提醒 */ quiet?: boolean } = {}): Promise<boolean> {
  const quoted = event.content.find((seg) => seg.type === 'reply')?.data as { messageId?: string } | undefined;
  const chat = resolveChatMemoryPeer(event);
  if (!chat || !canQuote(bot.platform)) return false;
  if (!quoted?.messageId) return !quiet && nudge(bot, event, chat, peeked);
  const saved = await getKvRedis()
    .get<string | About>(keyOf(bot.id, chat, quoted.messageId))
    .catch(() => null);
  if (!saved) return false;
  if (chat.peerType === 'contact') await getKvRedis().del(nudgeKey(bot.id, chat)).catch(() => undefined);
  const about: About = typeof saved === 'string' ? JSON.parse(saved) : saved;
  // 图片、语音转不过去；只发其中的文字会让人以为都发到了
  const text = event.content.every((seg) => ['reply', 'text', 'at'].includes(seg.type)) ? messageTextFromMessageEvent(event).trim() : '';
  const zh = /\p{Script=Han}/u.test(text + about.name);
  const allowed = await allowBotAction(bot.ownerId || 'global');
  const sent = !text ? null : allowed ? await sendAsOwner(bot, about, text) : { success: false, error: zh ? '发得太快了，过一分钟再试' : 'too many messages, try again in a minute' };
  const say = !sent
    ? zh ? '只能转发文字，请到网页回复。' : 'Only text can be passed on. Please answer on the website.'
    : sent.success
      ? about.peerType === 'group'
        ? zh ? '已发到那个群里，群里的人都看得到' : 'Sent to that group. Everyone there can see it'
        : zh ? `已发给${about.name}` : `Sent to ${about.name}`
      : zh ? `没有发出去：${sent.error ?? ''}` : `Not sent: ${sent.error ?? ''}`;
  await (quiet ? bot : withHistory(bot)).reply(event, [{ type: 'text', data: { text: say } }]);
  return true;
}
