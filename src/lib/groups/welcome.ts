import type { Bot } from '@/core/bot';
import { type BotSettings, getBotSettings, getChatPausedUntil } from '@/lib/bots/bot-settings';
import { fillName } from '@/lib/bots/fill-name';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import { getKvRedis } from '@/lib/data-layer';
import type { Message, MessageEvent, NoticeEvent, RequestEvent, SendResult } from '@/types';
import { recheckAccess } from './access';
import type { GroupSettings } from './cards';
import type { GroupContext } from './context';
import { groupLabel, isAdName, plainLabel as plainName } from './label';
import { getGroupMember } from './members';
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
/** 最近这段时间里的第几次。分成五格数，免得正好跨过整点时漏掉 */
async function nthLately(key: string, seconds: number): Promise<number> {
  const slot = Math.floor(Date.now() / 1000 / (seconds / 5));
  const [now, ...before] = await Promise.all([getKvRedis().incr(`${key}:${slot}`, seconds * 2), ...[1, 2, 3, 4, 5].map((i) => getKvRedis().get(`${key}:${slot - i}`))]);
  return before.reduce<number>((sum, x) => sum + Number(x ?? 0), now);
}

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

/** 名字是别人起的：像广告的、只剩符号的不念出来 */
const canSay = (name: string, words: readonly string[]) => Boolean(plainName(name)) && !isAdName(name, words);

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
  const count = await nthLately(`groups:joins:${where}`, RUSH_SEC);
  if (await kv.get(quiet)) return true;
  if (count > RUSH) {
    if (await first(quiet, QUIET_SEC)) {
      const name = groupLabel(bot.platform, { id: communityId, name: bot.platform === 'discord' ? event.guildName : event.groupName }, ownerReadsChinese(bot.name, botSettings));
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
/** 一分钟里最多私聊问几个人，免得大量申请占满机器人的发送次数。谁都能把机器人拉进自己的群，所以每个群也有上限，不能让一个群用光 */
const ASK_PER_MIN = { group: 20, bot: 200 };
const TELL_PER_DAY = { group: 10, bot: 100 };
const DAY_SEC = 24 * 60 * 60;
/** 问过以后这么久还没答对，再说的话多半是别的事，照常回答；说对了仍然通过 */
const ANSWER_MS = 10 * 60_000;
/** 夹在中间的别的话最多看这么多句，免得靠一直说来碰答案 */
const MAX_OTHER = 10;
const MAX_PENDING = 5;

/** 标点和空格不算。小数点留着，3.5 不能当成 3 */
const plain = (text: string) =>
  normalize(text)
    .replace(/(\d)\.(?=\d)/g, '$1d')
    .replace(/[\p{P}\s]+/gu, ' ')
    .trim();

/** 连着写、中间不空格的文字，不能靠前后有没有字母来判断是不是完整的一段 */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const inWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{M}\p{N}]/u.test(char) && !UNSPACED.test(char);
/** 只留下要空格的文字，其余的当成空格 */
const spacedOnly = (text: string[]) => text.map((c) => (inWord(c) ? c : ' ')).join('');
const NUMBER = /^\d+(?:d\d+)*$/;

/** 回答时常带的话，不算“多说的” */
const FILLER = /不好意思|不太|不知道|不确定|抱歉|麻烦|通过|一下|希望|学习|交流|阅读|遵守|群规|已经|怎么|[我你您他她它们的了吧呀啊哦呢嘛吗是就叫姓从在上里这那个来过看到见听说知道找搜刷发给让和跟请想求猜已并很]|群主|管理员|群里|介绍|推荐|告诉|拉进|邀请|应该|大概|可能|好像|记得|没错|答案|回答|你好|谢谢|别人|朋友|同事|同学|老师|网友|进群|加入/gu;
const FILLER_WORDS = new Set('i im we it its is was am are the a an my your our you this that of to in on at by via from through for with and about me us group owner admin named name called answer found find saw see heard hear read got think maybe probably hi hello hey thanks thank please'.split(' '));
const NOT = /[不没沒未非别別無无]/;
/** 有“不、没、别”这些字，但不是在否定 */
const NOT_A_NO = /没错|不错|不好意思|差不多|别人|特别|分别|非常/g;
const NO_WORD = /(?:^| )(?:not|no|never|neither|isn t|isnt|wasn t|wasnt|don t|dont|didn t|didnt|не|нет|no es|nicht|pas)(?: \S+){0,2} $/u;
/** 答案以外最多还能说多少：一个汉字、一个单词各算一，没有空格的别的文字四个算一。再多就是在把可能的都写上，或者在打广告 */
const MAX_EXTRA = 3;
/** 隔开的几段里，别的那段最多说多少 */
const MAX_ASIDE = 1;
const CONTACT = /加(?:我|微|薇|v|q|群|好友)|微信号|vx|telegram|whatsapp|\d(?: ?\d){4,}/;

function extraOf(text: string): number {
  let size = 0;
  const rest = text.replace(FILLER, '');
  for (const c of rest) if (UNSPACED.test(c)) size += /\p{Script=Han}/u.test(c) ? 1 : 0.25;
  for (const w of spacedOnly(Array.from(rest)).split(' ')) if (w && !FILLER_WORDS.has(w)) size += 1;
  return size;
}

/** 答案里夹着网址、违禁词或联系方式的，不自动放行 */
function isAd(said: string, answers: readonly string[], words: readonly string[]): boolean {
  const rest = answers.reduce((text, x) => (x ? text.replaceAll(normalize(x), ' ') : text), normalize(said));
  return findLinks(rest).length > 0 || Boolean(findWord(rest, words)) || CONTACT.test(rest);
}

/** 说到其中一个答案就算对，但不能是在否定它，也不能还说了很多别的。字母和数字要是完整的一段，答 10 不算答了 1；很短的答案要求更严 */
export function isRight(said: string, answers: readonly string[], words: readonly string[] = []): boolean {
  // 写一大段多半是在碰运气
  if (said.length > 200 || isAd(said, answers, words)) return false;
  const text = Array.from(plain(said));
  const joined = text.filter((c) => c !== ' ').join('');
  const known = answers.map(plain).filter(Boolean).sort((a, b) => b.length - a.length);
  const without = (part: string) => known.reduce((rest, x) => rest.replaceAll(x, ' '), part);
  /** 除了答案没说太多别的。用标点隔开的，每一段都不能是另一个猜测 */
  const brief = () => {
    const parts = normalize(said).replace(/(\d)\.(?=\d)/g, '$1d').split(/[\p{P}\n|]+|或者?|还是/u).map(plain).filter(Boolean);
    // 一个字一个字隔开写的也要认得；有单词时不能去掉空格
    const rest = without(text.some(inWord) ? text.join('') : joined);
    const aside = parts.filter((x) => [x, x.replaceAll(' ', '')].every((y) => without(y) === y)).map(extraOf);
    return extraOf(rest) <= MAX_EXTRA && aside.every((x) => x <= MAX_ASIDE);
  };
  return known.some((whole) => {
    const answer = Array.from(whole);
    if (!answer.some(inWord)) {
      const short = whole.replaceAll(' ', '');
      // 一个字的要整句就是它，后面可以带语气词：“不是”不算答了“是”
      if (Array.from(short).length === 1) return joined === short || (joined.startsWith(short) && /^[的呀啊哦呢吧了]+$/.test(joined.slice(short.length)));
      if (!brief()) return false;
      // “不是老周”“不同意”不算答了“老周”“同意”。只看同一句里前面的几个字
      const sentences = normalize(said).split(/[\p{P}\n]+/u).map((x) => plain(x).replaceAll(' ', ''));
      const fine = (line: string) => {
        for (let at = line.indexOf(short); at >= 0; at = line.indexOf(short, at + 1)) {
          if (!NOT.test(line.slice(0, at).replace(NOT_A_NO, '').slice(-6)) && !/^(?:不是|不对)/.test(line.slice(at + short.length))) return true;
        }
        return false;
      };
      return sentences.some(fine) || (!sentences.some((x) => x.includes(short)) && fine(joined));
    }
    // 把几个可能的都写上的不算
    const same = NUMBER.test(whole) ? (spacedOnly(text).match(/(?<![\p{L}\p{N}])\d+(?:d\d+)*(?![\p{L}\p{N}])/gu) ?? []) : answer.length <= 2 && answer.every(inWord) ? spacedOnly(text).split(' ').filter(Boolean) : [];
    if (same.some((w) => w !== whole) || !brief()) return false;
    return text.some((_, at) => {
      if (!answer.every((c, i) => text[at + i] === c) || (inWord(answer[0]) && inWord(text[at - 1])) || (inWord(answer.at(-1)) && inWord(text[at + answer.length]))) return false;
      const before = text.slice(0, at).join('');
      return !NO_WORD.test(before) && !NOT.test(before.replace(NOT_A_NO, '').slice(-6));
    });
  });
}

const triesKey = (botId: string, communityId: string, userId: string) => `groups:tries:${botId}:${communityId}:${userId}`;

/** 这段时间里的次数有没有超过。这个群超过了的不再算到机器人头上 */
const within = async (key: string, communityId: string, seconds: number, max: { group: number; bot: number }) =>
  (await nth(`${key}:${communityId}`, seconds)) <= max.group && (await nth(key, seconds)) <= max.bot;

/** 一天最多提醒这么多次，有人反复申请也吵不到主人 */
async function handOver(bot: Bot, settings: BotSettings, who: { name?: string; groupName?: string; communityId: string }, why: { zh: string; en: string }): Promise<void> {
  if (!(await within(`groups:apply-told:${bot.id}`, who.communityId, DAY_SEC, TELL_PER_DAY))) return;
  const name = plainName(who.name ?? '');
  const group = groupLabel(bot.platform, { id: who.communityId, name: who.groupName }, ownerReadsChinese(bot.name, settings));
  await tell(bot, settings, `🙋 ${name || '有人'}申请加入「${group}」，${why.zh}。请到群里决定要不要通过。`, `🙋 ${name || 'Someone'} asked to join “${group}”. ${why.en} Please approve or decline in the group. Bot (机器人): ${bot.name}`);
}

const shown = (said: string) => plainName(said) || '…';
const wrongThrice = (said: string) => ({ zh: `答了 ${MAX_TRIES} 次都不对，最后说的是“${shown(said)}”`, en: `They got the question wrong ${MAX_TRIES} times. Last answer: “${shown(said)}”.` });
const NOT_APPROVED = { zh: '答对了，但机器人没能通过。可能已经有人处理过，或者机器人没有审批的权限', en: 'They answered correctly, but the bot could not approve them. Someone may have handled it already, or the bot may lack the permission.' };

const AGAIN = { zh: '他之前答错过，机器人不再问他', en: 'They got the question wrong before, so the bot did not ask again.' };
/** 答错太多次的人又来申请：一天告诉主人一次。返回有没有告诉 */
async function applyAgain(bot: Bot, settings: BotSettings, who: { name?: string; groupName?: string; communityId: string }, userId: string): Promise<boolean> {
  if (!(await first(`groups:apply-again:${bot.id}:${who.communityId}:${userId}`, DAY_SEC))) return false;
  await handOver(bot, settings, who, AGAIN);
  return true;
}
const triedOut = async (botId: string, communityId: string, userId: string) => Number((await getKvRedis().get(triesKey(botId, communityId, userId))) ?? 0) >= MAX_TRIES;

/** at：什么时候申请的。asked：最近一次问他是什么时候。other：之后说了几句别的 */
type Pending = { at: number; asked: number; other?: number; flag: string; communityId: string; groupName?: string; name?: string };
const pendingKey = (botId: string, userId: string) => `groups:apply:${botId}:${userId}`;
const readPending = async (botId: string, userId: string) => (await getKvRedis().get<Pending[]>(pendingKey(botId, userId))) ?? [];
/** 改他在一个群的申请，null 是删掉；新的放最后。同一个人同时申请几个群时排队改，免得互相盖掉 */
async function changePending(botId: string, userId: string, communityId: string, entry: Pending | null, { last = true } = {}): Promise<void> {
  const kv = getKvRedis();
  const key = pendingKey(botId, userId);
  // 占不到时也要写，最多等一秒多
  let held = false;
  for (let i = 0; i < 25 && !(held = await first(`${key}:lock`, 5)); i++) await new Promise((r) => setTimeout(r, 50));
  try {
    const all = await readPending(botId, userId);
    const others = all.filter((x) => x.communityId !== communityId);
    const list = !entry ? others : last ? [...others, entry] : all.map((x) => (x.communityId === communityId ? entry : x));
    if (list.length) await kv.set(key, list.slice(-MAX_PENDING), { ex: PENDING_SEC });
    else await kv.del(key);
  } finally {
    if (held) await kv.del(`${key}:lock`);
  }
}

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
  const given = (Array.isArray(list) ? list.map((x) => x.answer) : []).filter((x): x is string => Boolean(x));
  // 没有单独给回答时，附言里可能连问题一起写着“问题：…答案：…”
  const said = given.length ? given.join('\n') : (d?.verify_info?.verify_message ?? '').split(/答案\s*[:：]/).at(-1)!.trim();
  const { userId, nickname: name } = event.sender;
  const who = { name, groupName: event.groupName, communityId };
  if (await triedOut(bot.id, communityId, userId)) {
    await applyAgain(bot, botSettings, who, userId);
    return true;
  }
  if (isRight(said, answers, settings.cleanup.words)) {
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
  if (await triedOut(bot.id, communityId, userId)) {
    if (await applyAgain(bot, botSettings, who, userId)) {
      const text = isChinese(question) ? '收到你的申请了，这次由管理员来处理，请等一等。' : 'We got your request. An admin will look at it this time.';
      await withHistory(bot).reply(event, say(text)).catch((e) => console.warn('[groups] answer applicant failed', String(e).slice(0, 200)));
    }
    return true;
  }
  if (!(await within(`groups:asked:${bot.id}`, communityId, 60, ASK_PER_MIN))) {
    if (await first(`groups:asked-many:${bot.id}:${communityId}`, QUIET_SEC)) await handOver(bot, botSettings, who, { zh: '这会儿申请的人太多，机器人没有逐个去问', en: 'Too many people are applying right now, so the bot has not asked everyone.' });
    return true;
  }
  // 先记下再问，他答得很快也对得上
  await changePending(bot.id, userId, communityId, { at: Date.now(), asked: Date.now(), flag: event.flag, ...who });
  const sent = await withHistory(bot).reply(event, say(ask(event.groupName, question))).catch((e): SendResult => ({ success: false, error: String(e) }));
  if (!sent.success) {
    await changePending(bot.id, userId, communityId, null);
    await handOver(bot, botSettings, who, { zh: '机器人没能私聊他问问题', en: 'The bot could not message them to ask the question.' });
  }
  return true;
}

/** 像是在问事情，不是在回答 */
const isQuestion = (said: string) => /[?？]|请问|怎么|怎样|如何|多少|什么|哪里|哪儿|能不能|可不可以|[吗嗎呢]\s*$|^(?:how|what|when|where|why|who|which|can|could|do|does|is|are)\b/iu.test(said);

/** 私聊里的话，可能是申请进群的人在回答问题。不是时返回 false，照常回答 */
export async function hearAnswer(bot: Bot, event: MessageEvent): Promise<boolean> {
  const { userId, nickname: name } = event.sender;
  // 发到主人个人账号的、点以前按钮的都不是在回答
  if (event.inPersonalAccount || event.messageId.startsWith('cb:')) return false;
  const all = await readPending(bot.id, userId);
  const now = all.at(-1);
  if (!now) return false;
  const rest = all.slice(0, -1);
  /** 改现在这一份；不写时删掉 */
  const keep = (entry: Pending | null = null) => changePending(bot.id, userId, now.communityId, entry, { last: false });
  const settings = await getGroupSettings(bot.id, now.communityId);
  const { enabled, review, question, answers } = settings.welcome;
  if (!enabled || !review || reviewLacks(bot.platform, settings.welcome)) {
    await keep();
    return false;
  }
  // 主人正在和他聊，不插话
  const peer = resolveChatMemoryPeer(event);
  if (peer && (await getChatPausedUntil(bot.id, peer)) !== null) return false;
  // 管理员已经让他进来了。平台给的进群时间只到秒
  const joinedAt = (await getGroupMember({ botId: bot.id, communityId: now.communityId, userId }))?.joinedAt;
  if (joinedAt && joinedAt >= now.at - 1000) {
    await keep();
    return false;
  }
  const reply = (text: string) => withHistory(bot).reply(event, say(text));
  const asked = () => keep({ ...now, asked: Date.now() });
  const zh = isChinese(question);
  const said = event.rawContent.trim();
  if (/^\/start(\s|@|$)/.test(said)) {
    await asked();
    await reply(ask(now.groupName, question));
    return true;
  }
  const who = { ...now, name: name ?? now.name };
  /** 还申请了别的群，接着问 */
  const next = async () => {
    const other = rest.at(-1);
    if (!other) return;
    const { welcome } = await getGroupSettings(bot.id, other.communityId);
    if (!welcome.enabled || !welcome.review || reviewLacks(bot.platform, welcome)) return changePending(bot.id, userId, other.communityId, null);
    await changePending(bot.id, userId, other.communityId, { ...other, asked: Date.now() }, { last: false });
    await reply(ask(other.groupName, welcome.question));
  };
  if (isRight(said, answers, settings.cleanup.words)) {
    // 连着发了两句对的，只办一次
    if (!(await first(`groups:approving:${bot.id}:${now.communityId}:${userId}:${now.at}`, DAY_SEC))) return true;
    await keep();
    const approved = await bot.handleGroupRequest(now.flag, true);
    await reply(approved ? (zh ? '答对了，已经通过，可以进群了。' : 'Correct. You’re in.') : zh ? '答对了，不过还要等管理员处理一下。' : 'Correct, but an admin still needs to let you in.');
    if (!approved) await handOver(bot, await getBotSettings(bot.id), who, NOT_APPROVED);
    await next();
    return true;
  }
  // 在问别的事，或者隔了很久：照常回答。管理员拒绝了他，平台不会通知，也靠这个放过他
  if (isQuestion(said) || Date.now() - now.asked > ANSWER_MS) {
    const other = (now.other ?? 0) + 1;
    await keep(other >= MAX_OTHER ? null : { ...now, other });
    return false;
  }
  const tries = await getKvRedis().incr(triesKey(bot.id, now.communityId, userId), TRIES_SEC);
  const left = MAX_TRIES - tries;
  if (left > 0) {
    await asked();
    await reply(zh ? `不对，再想想。还可以答 ${left} 次。\n${question}` : `That’s not it. You have ${left} ${left === 1 ? 'try' : 'tries'} left.\n${question}`);
    return true;
  }
  await keep();
  await reply(zh ? '还是不对，已经转给管理员，请等他处理。' : 'Still not right. An admin will look at your request.');
  await handOver(bot, await getBotSettings(bot.id), who, wrongThrice(said));
  await next();
  return true;
}
