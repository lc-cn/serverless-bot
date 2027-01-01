import type { Bot } from '@/core/bot';
import type { BotSettings } from '@/lib/bots/bot-settings';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { messageTextFromMessageEvent } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import { db, getKvRedis } from '@/lib/data-layer';
import { chatCacheKey, messageRowId, storedMessageId } from '@/lib/persistence/chat-store';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { inBackground } from '@/lib/shared/in-background';
import type { ActionResult, Message, MessageEvent, SendTarget } from '@/types';
import { recheckAccess } from './access';
import { claimAction, finishAction } from './actions';
import type { CleanupRule, CleanupSettings } from './cleanup-settings';
import { getCommunity, type Community } from './communities';
import type { GroupContext } from './context';
import { groupLabel, isAdName, memberLabel, plainLabel } from './label';
import { addStrike, getGroupMember } from './members';
import { digestOf, MINUTE_MS, noteSaid, withRecent } from './recent';
import { badLink, contentHit, excerptOf, type Hit } from './rules';
import { spokenIn } from './spoken';
import { checkTrials, noteTrialHit, ROLE_UNKNOWN } from './trial';

/** 清理违规：看一条群消息违没违规，该删就删、提醒、禁言。从不踢人 */

const NEWCOMER_MS = 24 * 60 * 60_000;
/** 一分钟内违规这么多条，不管是第几次都先禁言十分钟 */
const BURST = 5;
const BURST_MUTE_SEC = 600;
/** 管理员名单最多晚这么久才更新 */
const ROLE_FRESH_MS = 5 * MINUTE_MS;
const AT_ONCE = 5;

/** 只凭这条消息本身就看得出违规。长连接消息太多要丢掉一些时，命中的不丢。要快，不能查库 */
export function breaksRules(event: MessageEvent, cleanup: CleanupSettings): boolean {
  return contentHit(spokenIn(event), cleanup) !== null;
}

/** 这里出错不影响处理消息 */
const quietly = (what: string, work: Promise<unknown>) => inBackground(work.catch((e) => console.warn(`[groups] ${what} failed`, String(e).slice(0, 200))));

/** 这条消息以前记过没有，当时是不是真的处罚了 */
async function earlier(botId: string, communityId: string, messageId: string): Promise<{ punished: boolean; undone: boolean } | null> {
  const row = await db.queryOne<{ trial: number; undone_at: number | null }>('SELECT trial, undone_at FROM community_actions WHERE bot_id = ? AND community_id = ? AND message_id = ?', [botId, communityId, storedMessageId(messageId)]);
  return row && { punished: Number(row.trial) === 0, undone: row.undone_at != null };
}

/**
 * 群成员说的每句话、改的每条消息都先到这里，只在打开了清理违规时调用。
 * 返回 true 是已经处罚，这条消息不存、不回答；试运行、查不到身份时只记录，返回 false。
 * 同一条消息可能来两次：先用 claimAction 占住，第二次来时照第一次的结果返回。
 */
export async function guardMessage(ctx: GroupContext<MessageEvent>): Promise<boolean> {
  const { bot, event, communityId, settings: { cleanup }, botSettings } = ctx;
  quietly('check trials', checkTrials(bot, botSettings));
  const { userId } = event.sender;
  if (!userId) return false;
  const said = spokenIn(event);
  const person = `${bot.id}\n${communityId}\n${userId}`;
  const chat = event.groupId ?? communityId;
  // 改过的消息带的是原来的时间，也不算刷屏
  const at = event.edited ? Date.now() : event.timestamp;
  const noted = event.edited
    ? null
    : await withRecent(person, (r) => ({ ...noteSaid(r, { id: event.messageId, chat, at, ...digestOf(said.text), album: said.album }), album: said.album ? r.albums?.[said.album] : undefined }));
  if (noted?.album !== undefined) {
    // 同一组里已经有一张违规了：跟着删，不另外算一次
    if (noted.album) await bot.tryRecall(chat, event.messageId);
    return noted.album;
  }

  const found = contentHit(said, cleanup) ?? (cleanup.flood && noted?.flood ? { rule: 'flood' as const } : null);
  const tooEarly = !found && cleanup.newcomers && (said.media || badLink(said, cleanup.sites) !== undefined);
  if (!found && !tooEarly) return false;
  const name = event.sender.fullName || event.sender.nickname;
  const who = { botId: bot.id, communityId, userId, name };
  const member = await getGroupMember(who);
  if (member?.trusted) return false;
  const hit: Hit | null = found ?? (member?.joinedAt && Date.now() - member.joinedAt < NEWCOMER_MS ? { rule: 'newcomer' } : null);
  if (!hit) return false;
  const [role, community] = await Promise.all([bot.memberRole(event), getCommunity(bot.id, communityId)]);
  if (role === 'owner' || role === 'admin') return false;

  const live = role === 'normal' && Boolean(community?.liveAt);
  // 试运行时一阵刷屏只记一条
  if (!live && hit.rule === 'flood' && !noted?.first) return (await earlier(bot.id, communityId, event.messageId))?.punished ?? false;
  if (live && !(await isStillMember(bot, event, person))) return false;
  let messageId = event.messageId;
  if (event.edited) {
    const before = await earlier(bot.id, communityId, messageId);
    if (before?.punished && !before.undone) return true;
    // 原来那条可能只是记录过，改成广告以后要另外算
    messageId = `${messageId}:${event.id}`;
  }
  const id = await claimAction({ ...who, messageId, rule: hit.rule, trial: !live, excerpt: excerptOf([said.text, ...said.names].filter(Boolean).join('\n') || event.rawContent, hit) });
  if (!id) return (await earlier(bot.id, communityId, messageId))?.punished ?? false;
  if (said.album) await withRecent(person, (r) => void (r.albums = { ...r.albums, [said.album!]: live }));
  if (live) {
    // 占住以后不管哪一步出错，这条都不能再当成正常消息去回答
    await punish(ctx, { id, hit, chat, at, person, name, album: said.album, community: community! }).catch((e) => console.error('[groups] punish failed', { botId: bot.id }, String(e).slice(0, 200)));
    return true;
  }
  if (role === 'unknown') await db.execute('UPDATE community_actions SET delete_result = ? WHERE id = ?', [ROLE_UNKNOWN, id]);
  else if (community) quietly('trial notice', noteTrialHit(bot, botSettings, community));
  return false;
}

/** Telegram 的管理员名单晚几分钟才更新，刚升上来的人处罚前再问一次 */
async function isStillMember(bot: Bot, event: MessageEvent, person: string): Promise<boolean> {
  if (bot.platform !== 'telegram') return true;
  const fresh = await withRecent(person, (r) => r.checkedAt !== undefined && Date.now() - r.checkedAt < ROLE_FRESH_MS);
  if (fresh) return true;
  const detail = await bot.getUserDetail(event.sender.userId, event.groupId);
  if (detail && detail.role !== 'normal') return false;
  if (detail) await withRecent(person, (r) => void (r.checkedAt = Date.now()));
  return true;
}

type Case = { id: string; hit: Hit; chat: string; at: number; person: string; name?: string; album?: string; community: Community };

async function punish({ bot, event, communityId, settings: { cleanup }, botSettings }: GroupContext<MessageEvent>, { id, hit, chat, at, person, name, album, community }: Case): Promise<void> {
  const who = { botId: bot.id, communityId, userId: event.sender.userId, name };
  const burst = await withRecent(person, (r) => {
    r.hits = [...r.hits.filter((x) => x > at - MINUTE_MS), at].slice(-BURST * 2);
    if (r.mutedAt !== undefined && at - r.mutedAt > MINUTE_MS) r.mutedAt = undefined;
    // 刷屏的删掉这一串，一组图片的删掉整组
    const same = r.said.find((x) => x.id === event.messageId)?.text ?? '';
    const along = r.said.filter((x) => !x.gone && x.id !== event.messageId && ((album && x.album === album) || (hit.rule === 'flood' && (x.at > at - 10_000 || (same !== '' && x.text === same)))));
    for (const x of r.said) if (x.id === event.messageId || along.includes(x)) x.gone = true;
    return { count: r.hits.length, along };
  });
  const deleted = await bot.tryRecall(chat, event.messageId);
  const { counted, strikes } = await addStrike(who);
  const usual = counted ? [cleanup.mute1, cleanup.mute2, cleanup.mute3][Math.min(Math.max(strikes, 1), 3) - 1] : 0;
  // 主人选了都不禁言时，连着发也不禁
  const canMute = Math.max(cleanup.mute1, cleanup.mute2, cleanup.mute3) > 0;
  // 几条同时处理时只由一条去禁言；读和改在一起，中间不能等
  const seconds = await withRecent(person, (r) => {
    const time = usual || (canMute && burst.count >= BURST && r.mutedAt === undefined ? BURST_MUTE_SEC : 0);
    if (time) r.mutedAt = at;
    return time;
  });
  const muted: ActionResult | undefined = seconds ? await muteLongest(bot, chat, who.userId, person, seconds) : undefined;
  await finishAction(id, { deleted, muted, counted });

  for (let i = 0; i < burst.along.length; i += AT_ONCE) await Promise.all(burst.along.slice(i, i + AT_ONCE).map((x) => bot.tryRecall(x.chat, x.id)));
  await forget(bot, burst.along);
  if (!deleted.ok && deleted.reason === 'no_permission') quietly('recheck access', recheckAccess(bot, communityId, 'delete'));
  if (muted && !muted.ok && muted.reason === 'no_permission') quietly('recheck access', recheckAccess(bot, communityId, 'mute'));
  const mutedFor = muted?.ok ? seconds : 0;
  if (counted || mutedFor) await remind(bot, event, { rule: hit.rule, deleted: deleted.ok, mutedFor, warn: strikes === 1 && cleanup.mute2 > 0, words: cleanup.words, name, chat, communityId, zh: ownerReadsChinese(bot.name + community.name, botSettings) });
  if (counted && strikes >= 3) await tellRepeat(bot, botSettings, { community, userId: who.userId, name, strikes, rule: hit.rule, mutedFor, said: messageTextFromMessageEvent(event) });
}

/** 同时在办的有更长的禁言时，短的可能后到、把长的盖掉，所以短的办完再补一次长的 */
export async function muteLongest(bot: Pick<Bot, 'tryMute'>, chat: string, userId: string, person: string, seconds: number): Promise<ActionResult> {
  await withRecent(person, (r) => void (r.muting = { count: (r.muting?.count ?? 0) + 1, longest: Math.max(seconds, r.muting?.longest ?? 0) }));
  const done = await bot.tryMute(chat, userId, seconds);
  const longest = await withRecent(person, (r) => {
    const { count = 1, longest = seconds } = r.muting ?? {};
    r.muting = count > 1 ? { count: count - 1, longest } : undefined;
    return longest;
  });
  if (longest > seconds) await bot.tryMute(chat, userId, longest);
  return done;
}

/** 前面几条当时还不算违规，已经存下了。群里删掉的，聊天记录、AI 的记忆和总结里也不留 */
async function forget(bot: Bot, said: { id: string; chat: string }[]): Promise<void> {
  if (!said.length) return;
  const ids = said.map((x) => messageRowId(bot.platform, bot.id, 'group', x.chat, x.id));
  await db.execute(`DELETE FROM messages WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
  await getKvRedis().del(...new Set(said.map((x) => chatCacheKey(bot.platform, bot.id, 'group', x.chat))));
}

const WHY: Record<CleanupRule, { zh: string; en: string }> = {
  link: { zh: '这里不能发没放行的链接', en: 'links that aren’t on the allowed list can’t be posted here' },
  word: { zh: '消息里有这个群不让说的词', en: 'your message has a word that isn’t allowed here' },
  flood: { zh: '消息发得太多太快', en: 'that’s too many messages too fast' },
  newcomer: { zh: '进群 24 小时内不能发链接、图片和视频', en: 'links, pictures and videos aren’t allowed in the first 24 hours after joining' },
};

const lasting = (seconds: number, zh: boolean) => {
  const [n, unit] = seconds >= 86_400 ? [seconds / 86_400, zh ? '天' : 'day'] : seconds >= 3600 ? [seconds / 3600, zh ? '小时' : 'hour'] : [seconds / 60, zh ? '分钟' : 'minute'];
  return zh ? `${n} ${unit}` : `${n} ${unit}${n === 1 ? '' : 's'}`;
};

const REMIND_SEC = 60;
/** 一个群一分钟最多说几条，免得一波广告引来一波提醒 */
const REMINDS = 3;
type Reminder = { rule: CleanupRule; deleted: boolean; mutedFor: number; warn: boolean; words: readonly string[]; name?: string; chat: string; communityId: string; zh: boolean };

/** 在群里说一声为什么。只删没禁言的，同一个人每分钟只说一次，一个群每分钟最多说三条；禁言了的每次都说，不然他不知道怎么了。不念原文，名字像广告的也不念 */
async function remind(bot: Bot, event: MessageEvent, { rule, deleted, mutedFor, warn, words, name = '', chat, communityId, zh }: Reminder): Promise<void> {
  if (!mutedFor) {
    const kv = getKvRedis();
    if ((await kv.set(`groups:remind:${bot.id}:${communityId}:${event.sender.userId}`, 1, { nx: true, ex: REMIND_SEC })) == null) return;
    if ((await kv.incr(`groups:reminds:${bot.id}:${communityId}:${Math.floor(Date.now() / 1000 / REMIND_SEC)}`, REMIND_SEC * 2)) > REMINDS) return;
  }
  const ad = name !== '' && isAdName(name, words);
  const why = WHY[rule][zh ? 'zh' : 'en'];
  const done = zh
    ? `${deleted ? '，已删除' : '，请自己删掉'}${mutedFor ? `，禁言 ${lasting(mutedFor, zh)}` : ''}。${warn && !mutedFor ? '再犯会禁言。' : ''}弄错了请联系群主。`
    : `. ${deleted ? 'It was deleted' : 'Please delete it'}${mutedFor ? `, and you’re muted for ${lasting(mutedFor, zh)}` : ''}. ${warn && !mutedFor ? 'Next time you’ll be muted. ' : ''}If this is a mistake, contact the group owner.`;
  const text = { type: 'text' as const, data: { text: `${ad ? (zh ? '刚才发消息的群友，' : 'To the person who just posted: ') : ' '}${why}${done}` } };
  const message: Message = ad ? [text] : [{ type: 'at', data: { userId: event.sender.userId, name: plainLabel(name) || (zh ? '群友' : 'member') } }, text];
  const speaker = withHistory(bot);
  // QQ 回复收到的消息不占主动发言的次数
  if (bot.platform === 'qq' && (await speaker.reply(event, message)).success) return;
  const raw = event.raw as { is_topic_message?: boolean; message_thread_id?: number } | undefined;
  const target: SendTarget = { type: 'group', groupId: chat, ...(bot.platform === 'telegram' && raw?.is_topic_message && raw.message_thread_id ? { threadId: String(raw.message_thread_id) } : {}) };
  await speaker.sendMessage(target, message);
}

const DAY_SEC = 24 * 60 * 60;
const TOLD_PER_DAY = 20;

/** 同一个人第三次起，告诉主人。一个群一天最多说这么多次，其余的在记录里 */
async function tellRepeat(bot: Bot, settings: BotSettings, x: { community: Community; userId: string; name?: string; strikes: number; rule: CleanupRule; mutedFor: number; said: string }): Promise<void> {
  if ((await getKvRedis().incr(`groups:repeat:${bot.id}:${x.community.id}:${Math.floor(Date.now() / 1000 / DAY_SEC)}`, DAY_SEC)) > TOLD_PER_DAY) return;
  const zh = ownerReadsChinese(bot.name, settings);
  const where = groupLabel(bot.platform, x.community, zh);
  const person = memberLabel(bot.platform, { id: x.userId, name: x.name }, zh);
  const what = { link: ['发没放行的链接', 'posting links'], word: ['说违禁词', 'using a banned word'], flood: ['刷屏', 'flooding the chat'], newcomer: ['刚进群就发链接或图片', 'posting links or pictures right after joining'] }[x.rule][zh ? 0 : 1];
  const said = x.said.trim() ? `\n${zh ? '这次说的：' : 'This time: '}${x.said.trim().slice(0, 100)}` : '';
  const site = getPublicAppUrl();
  const url = site ? `\n${site}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=groups` : '';
  await tellOwner(
    bot,
    settings,
    zh
      ? `🧹 机器人「${bot.name}」：「${where}」里的 ${person} 第 ${x.strikes} 次违规（${what}）${x.mutedFor ? `，已禁言 ${lasting(x.mutedFor, zh)}` : '，没有禁言'}。${said}\n没冤枉他、要移出群，或者弄错了要放开，都在「群管理」的处理记录里点。${url}`
      : `🧹 Your bot (机器人) “${bot.name}”: ${person} in “${where}” has now broken the rules ${x.strikes} times (latest: ${what})${x.mutedFor ? ` and was muted for ${lasting(x.mutedFor, zh)}` : ' and was not muted'}.${said}\nTo remove them, or to undo a mistake, open the cleanup log under Groups.${url}`,
  );
}
