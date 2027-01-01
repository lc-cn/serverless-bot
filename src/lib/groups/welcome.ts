import type { Bot } from '@/core/bot';
import { type BotSettings, getBotSettings } from '@/lib/bots/bot-settings';
import { fillName } from '@/lib/bots/fill-name';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { withHistory } from '@/lib/chat/record-history';
import { getKvRedis } from '@/lib/data-layer';
import type { Message, MessageEvent, NoticeEvent, RequestEvent, SendResult } from '@/types';
import { plainName, recheckAccess } from './access';
import type { GroupSettings } from './cards';
import type { GroupContext } from './context';
import { getGroupSettings } from './settings';
import { findLinks, findWord, normalize } from './text';
import { canReview, reviewLacks } from './welcome-settings';

/** 迎接新人：进群时发欢迎语，申请进群时核对答案。这几个只在打开了这张卡片时调用，返回 true 是处理了，不再运行流程 */

const isChinese = (text: string) => /\p{Script=Han}/u.test(text);
const say = (text: string): Message => [{ type: 'text', data: { text } }];

/** 占住一件事，在这段时间里只有第一个返回 true */
const first = async (key: string, seconds: number) => (await getKvRedis().set(key, 1, { nx: true, ex: seconds })) != null;
/** 这段时间里的第几次 */
const nth = (key: string, seconds: number) => getKvRedis().incr(`${key}:${Math.floor(Date.now() / 1000 / seconds)}`, seconds);

async function tell(bot: Bot, settings: BotSettings, zh: string, en: string): Promise<void> {
  await tellOwner(bot, settings, ownerReadsChinese(bot.name, settings) ? zh : en).catch((e) => console.warn('[groups] tell owner failed', String(e).slice(0, 200)));
}

// ---------- 欢迎语 ----------

/** 发了一条以后这么久不再发 */
const GREET_GAP_SEC = 60;
/** 十分钟里来了超过这么多次，多半是广告号，停一小时 */
const RUSH = 20;
const RUSH_SEC = 10 * 60;
const QUIET_SEC = 60 * 60;
const NAMED_MAX = 5;

type Person = { id: string; name?: string };

/** 名字是别人起的：有违禁词、网址或只剩符号的，不念出来 */
const canSay = (name: string, words: readonly string[]) => Boolean(plainName(name)) && !findWord(name, words) && !findLinks(name).length;

/** 先称呼新来的人，再说欢迎语。写了 {名字} 的，称呼放在那里 */
export function greeting(text: string, people: Person[], words: readonly string[]): Message {
  const zh = isChinese(text);
  const named = people.slice(0, NAMED_MAX).flatMap(({ id, name }, i): Message => {
    const who: Message = !id || (name && !canSay(name, words)) ? say(zh ? '新朋友' : 'new member') : [{ type: 'at', data: { userId: id, ...(name ? { name: plainName(name) } : {}) } }];
    return i ? [...say(' '), ...who] : who;
  });
  const who = people.length > NAMED_MAX ? [...named, ...say(zh ? ` 等 ${people.length} 人` : ` and ${people.length - NAMED_MAX} more`)] : named;
  const parts = fillName(text, '\uE000').split('\uE000');
  const message = parts.length > 1 ? parts.flatMap((part, i) => [...(i ? who : []), ...(part ? say(part) : [])]) : [...who, ...say(` ${text}`)];
  // 挨着的文字并成一段，发出前的检查才看得出拆开的违禁词
  return message.reduce<Message>((all, seg) => {
    const last = all.at(-1);
    return last?.type === 'text' && seg.type === 'text' ? [...all.slice(0, -1), ...say(String(last.data.text) + String(seg.data.text))] : [...all, seg];
  }, []);
}

/** 有人进群。主人关了自动回复、或有自己搭的欢迎流程时不会调用 */
export async function greetNewcomer({ bot, event, communityId, settings, botSettings }: GroupContext<NoticeEvent>): Promise<boolean> {
  const { greet, text } = settings.welcome;
  if (!greet || !text) return false;
  const kv = getKvRedis();
  const where = `${bot.id}:${communityId}`;
  const quiet = `groups:greet-quiet:${where}`;
  const count = await nth(`groups:joins:${where}`, RUSH_SEC);
  if (await kv.get(quiet)) return true;
  if (count > RUSH) {
    if (await first(quiet, QUIET_SEC)) {
      const name = plainName((bot.platform === 'discord' ? event.guildName : event.groupName) ?? '') || communityId;
      await tell(
        bot,
        botSettings,
        `⚠️ 「${name}」短时间里进来了很多人，可能是广告号。机器人「${bot.name}」先停发欢迎语，一小时后自动恢复。`,
        `⚠️ A lot of people joined “${name}” in a short time, possibly spam accounts. Your bot (机器人) “${bot.name}” has stopped welcoming them and will start again in an hour.`,
      );
    }
    return true;
  }
  const gap = `groups:greeted:${where}`;
  if (!(await first(gap, GREET_GAP_SEC))) return true;
  const people = event.people ?? [{ id: event.sender.userId, name: event.sender.nickname }];
  const sent = await withHistory(bot).reply(event, greeting(text, people, settings.cleanup.words)).catch((e): SendResult => ({ success: false, error: String(e) }));
  if (sent.success) return true;
  console.warn('[groups] greet failed', { botId: bot.id }, String(sent.error).slice(0, 200));
  // 没发出去不算发过，下一个人来时再试
  await kv.del(gap);
  if (await first(`groups:greet-check:${where}`, RUSH_SEC)) {
    // QQ 不一定让查权限，只能看它拒绝了没有；发得太快和网络问题不算
    const refused = bot.platform === 'qq' && /QQ API error: 4(?!29)/.test(String(sent.error)) ? 'speak' : undefined;
    await recheckAccess(bot, communityId, refused).catch((e) => console.warn('[groups] check access failed', String(e).slice(0, 200)));
  }
  return true;
}

/** 主人想先看看：照这段话发一条到群里 */
export async function tryGreeting(bot: Bot, communityId: string, text: string, settings: GroupSettings): Promise<SendResult | 'no_channel'> {
  let groupId: string | undefined = communityId;
  if (bot.platform === 'discord') {
    // 和真的有人进来时一样，由适配器找出说话的频道
    const event = { type: 'notice', happening: 'join', platform: 'discord', guildId: communityId, sender: { userId: '', role: 'normal' }, raw: { op: 0, me: '', t: 'GUILD_MEMBER_ADD', d: { guild_id: communityId } } } as unknown as NoticeEvent;
    await bot.completeEvent(event);
    groupId = event.groupId;
  }
  if (!groupId) return 'no_channel';
  return withHistory(bot).sendMessage({ type: 'group', groupId }, greeting(text, [{ id: '' }], settings.cleanup.words));
}

// ---------- 入群申请 ----------

const MAX_TRIES = 3;
/** 答错的次数记这么久；转给主人以后，这段时间里不再处理他 */
const TRIES_SEC = 7 * 24 * 60 * 60;
const PENDING_SEC = 24 * 60 * 60;
/** 一分钟里最多私聊问几个人，免得大量申请占满机器人的发送次数 */
const ASK_PER_MIN = 20;
const TELL_PER_DAY = 30;
const DAY_SEC = 24 * 60 * 60;
const MAX_PENDING = 5;

/** 标点和空格不算。小数点留着，3.5 不能当成 3 */
const plain = (text: string) =>
  normalize(text)
    .replace(/(\d)\.(?=\d)/g, '$1d')
    .replace(/[\p{P}\s]+/gu, ' ')
    .trim();

/** 说到其中一个答案就算对。字母和数字要是完整的一段，答 10 不算答了 1 */
export function isRight(said: string, answers: readonly string[]): boolean {
  // 写一大段多半是在碰运气
  if (said.length > 200) return false;
  const words = ` ${plain(said)} `;
  return answers.some((x) => {
    const answer = plain(x);
    if (!answer) return false;
    if (!/[a-z0-9]/.test(answer)) return words.replaceAll(' ', '').includes(answer.replaceAll(' ', ''));
    for (let at = words.indexOf(answer); at >= 0; at = words.indexOf(answer, at + 1)) {
      const before = /[a-z0-9]/.test(answer[0]) && /[a-z0-9]/.test(words[at - 1] ?? '');
      const after = /[a-z0-9]/.test(answer.at(-1)!) && /[a-z0-9]/.test(words[at + answer.length] ?? '');
      if (!before && !after) return true;
    }
    return false;
  });
}

const triesKey = (botId: string, communityId: string, userId: string) => `groups:tries:${botId}:${communityId}:${userId}`;

/** 一天最多提醒这么多次，有人反复申请也吵不到主人 */
async function handOver(bot: Bot, settings: BotSettings, who: { name?: string; groupName?: string; communityId: string }, why: { zh: string; en: string }): Promise<void> {
  if ((await nth(`groups:apply-told:${bot.id}`, DAY_SEC)) > TELL_PER_DAY) return;
  const name = plainName(who.name ?? '');
  const group = plainName(who.groupName ?? '') || who.communityId;
  await tell(bot, settings, `🙋 ${name || '有人'}申请加入「${group}」，${why.zh}。请到群里决定要不要通过。`, `🙋 ${name || 'Someone'} asked to join “${group}”. ${why.en} Please approve or decline in the group. Bot (机器人): ${bot.name}`);
}

const shown = (said: string) => plainName(said) || '…';
const wrongThrice = (said: string) => ({ zh: `答了 ${MAX_TRIES} 次都不对，最后说的是“${shown(said)}”`, en: `They got the question wrong ${MAX_TRIES} times. Last answer: “${shown(said)}”.` });
const NOT_APPROVED = { zh: '答对了，但机器人没能通过。可能已经有人处理过，或者机器人没有审批的权限', en: 'They answered correctly, but the bot could not approve them. Someone may have handled it already, or the bot may lack the permission.' };

type Pending = { flag: string; communityId: string; groupName?: string; name?: string };
const pendingKey = (botId: string, userId: string) => `groups:apply:${botId}:${userId}`;
const readPending = async (botId: string, userId: string) => (await getKvRedis().get<Pending[]>(pendingKey(botId, userId))) ?? [];
const writePending = (botId: string, userId: string, list: Pending[]) =>
  list.length ? getKvRedis().set(pendingKey(botId, userId), list.slice(-MAX_PENDING), { ex: PENDING_SEC }) : getKvRedis().del(pendingKey(botId, userId));

const ask = (groupName: string | undefined, question: string) => {
  const group = plainName(groupName ?? '');
  return isChinese(question) ? `你申请加入${group ? `「${group}」` : '群'}，请先回答：\n${question}\n\n直接在这里回复就行。` : `You asked to join ${group ? `“${group}”` : 'the group'}. Please answer first:\n${question}\n\nJust reply here.`;
};

/** QQ 的申请里已经带着答案，答错就拒绝并说明，让他再申请一次 */
async function reviewQQ({ bot, event, communityId, settings, botSettings }: GroupContext<RequestEvent>): Promise<boolean> {
  const d = ((event.raw ?? {}) as { d?: { apply_source?: string; verify_info?: { verify_message?: string; review_qa_list?: { answer?: string }[] } } }).d;
  // 群成员邀请的人没有机会回答，留给主人
  if (d?.apply_source === 'invited') return false;
  const { question, answers } = settings.welcome;
  const list = d?.verify_info?.review_qa_list;
  const said = [d?.verify_info?.verify_message, ...(Array.isArray(list) ? list.map((x) => x.answer) : [])].filter(Boolean).join('\n');
  const { userId, nickname: name } = event.sender;
  const who = { name, groupName: event.groupName, communityId };
  if (isRight(said, answers)) {
    if (!(await bot.handleGroupRequest(event.flag, true))) await handOver(bot, botSettings, who, NOT_APPROVED);
    return true;
  }
  const tries = await getKvRedis().incr(triesKey(bot.id, communityId, userId), TRIES_SEC);
  if (tries === MAX_TRIES) await handOver(bot, botSettings, who, wrongThrice(said));
  if (tries >= MAX_TRIES) return true;
  const zh = isChinese(question + answers.join(''));
  const reason = question ? (zh ? `请在申请里回答：${question}` : `Please answer this in your request: ${question}`) : zh ? '答案不对，可以再申请一次' : 'Wrong answer. You can apply again.';
  if (!(await bot.handleGroupRequest(event.flag, false, reason))) console.warn('[groups] decline failed', { botId: bot.id });
  return true;
}

/** 有人申请进群。关了自动回复也会调用；有自己搭的审批流程时不会 */
export async function handleJoinRequest(ctx: GroupContext<RequestEvent>): Promise<boolean> {
  const { bot, event, communityId, settings, botSettings } = ctx;
  const { review, question } = settings.welcome;
  if (!review || event.subType !== 'group_join' || !canReview(bot.platform) || reviewLacks(bot.platform, settings.welcome)) return false;
  if (bot.platform === 'qq') return reviewQQ(ctx);
  const { userId, nickname: name } = event.sender;
  const who = { name, groupName: event.groupName, communityId };
  // 已经转给主人了
  if (Number((await getKvRedis().get(triesKey(bot.id, communityId, userId))) ?? 0) >= MAX_TRIES) return true;
  if ((await nth(`groups:asked:${bot.id}`, 60)) > ASK_PER_MIN) {
    if (await first(`groups:asked-many:${bot.id}`, QUIET_SEC)) await handOver(bot, botSettings, who, { zh: '这会儿申请的人太多，机器人没有逐个去问', en: 'Too many people are applying right now, so the bot has not asked everyone.' });
    return true;
  }
  // 先记下再问，他答得很快也对得上
  const others = (await readPending(bot.id, userId)).filter((x) => x.communityId !== communityId);
  await writePending(bot.id, userId, [...others, { flag: event.flag, ...who }]);
  const sent = await withHistory(bot).reply(event, say(ask(event.groupName, question))).catch((e): SendResult => ({ success: false, error: String(e) }));
  if (!sent.success) {
    await writePending(bot.id, userId, others);
    await handOver(bot, botSettings, who, { zh: '机器人没能私聊他问问题', en: 'The bot could not message them to ask the question.' });
  }
  return true;
}

/** 私聊里的话，可能是申请进群的人在回答问题。不是时返回 false，照常回答 */
export async function hearAnswer(bot: Bot, event: MessageEvent): Promise<boolean> {
  const { userId, nickname: name } = event.sender;
  // 发到主人个人账号的、点以前按钮的都不是在回答
  if (event.inPersonalAccount || event.messageId.startsWith('cb:')) return false;
  const all = await readPending(bot.id, userId);
  const now = all.at(-1);
  if (!now) return false;
  const rest = all.slice(0, -1);
  const settings = await getGroupSettings(bot.id, now.communityId);
  const { enabled, review, question, answers } = settings.welcome;
  if (!enabled || !review || reviewLacks(bot.platform, settings.welcome)) {
    await writePending(bot.id, userId, rest);
    return false;
  }
  const reply = (text: string) => withHistory(bot).reply(event, say(text));
  const zh = isChinese(question);
  const said = event.rawContent.trim();
  if (/^\/start(\s|@|$)/.test(said)) {
    await reply(ask(now.groupName, question));
    return true;
  }
  const who = { ...now, name: name ?? now.name };
  /** 还申请了别的群，接着问 */
  const next = async () => {
    const other = rest.at(-1);
    if (!other) return;
    const { welcome } = await getGroupSettings(bot.id, other.communityId);
    if (welcome.question) await reply(ask(other.groupName, welcome.question));
  };
  if (isRight(said, answers)) {
    await writePending(bot.id, userId, rest);
    const approved = await bot.handleGroupRequest(now.flag, true);
    await reply(approved ? (zh ? '答对了，已经通过，可以进群了。' : 'Correct. You’re in.') : zh ? '答对了，不过还要等管理员处理一下。' : 'Correct, but an admin still needs to let you in.');
    if (!approved) await handOver(bot, await getBotSettings(bot.id), who, NOT_APPROVED);
    await next();
    return true;
  }
  const tries = await getKvRedis().incr(triesKey(bot.id, now.communityId, userId), TRIES_SEC);
  const left = MAX_TRIES - tries;
  if (left > 0) {
    await reply(zh ? `不对，再想想。还可以答 ${left} 次。\n${question}` : `That’s not it. You have ${left} ${left === 1 ? 'try' : 'tries'} left.\n${question}`);
    return true;
  }
  await writePending(bot.id, userId, rest);
  await reply(zh ? '还是不对，已经转给管理员，请等他处理。' : 'Still not right. An admin will look at your request.');
  await handOver(bot, await getBotSettings(bot.id), who, wrongThrice(said));
  await next();
  return true;
}
