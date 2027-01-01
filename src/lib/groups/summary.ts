import { adapterRegistry } from '@/core';
import type { Bot } from '@/core/bot';
import { type BotSettings, getBotSettings } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { sendAs } from '@/lib/chat/ai-message';
import { messageTextFromMessageEvent } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import { findBrain } from '@/lib/customers/assistant';
import { db, getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { dateIn, zonedTime } from '@/lib/shared/schedule-time';
import type { BotConfig, MessageEvent } from '@/types';
import '@/adapters';
import { recheckAccess } from './access';
import { hasCard } from './cards';
import { listAllChannels, listCommunities, type Community } from './communities';
import type { GroupContext } from './context';
import { groupLabel } from './label';
import { getGroupMember, setNoSummary } from './members';
import { noteMissing, tablesMissing } from './missing-tables';
import { withLive } from './overview';
import { resolveSettings, SHARED } from './settings';
import { noticeText, seenByOthers, SUMMARY_MAX_PLACES, type SummaryOutcome, type SummaryReport, type SummarySettings } from './summary-settings';
import { addPromise, dropState, forgetWritten, getFinal, listFinals, listStates, markOf, moveState, type Place, saveFinal, saveState, type SummaryState } from './summary-store';
import { isQuotaError, rollIfMany, SummaryBusy, wishOf, writeSummary } from './summary-write';
import type { CleanupSettings } from './cleanup-settings';

const HOUR_MS = 60 * 60_000;
/** 过了点这么久还没写成（例如服务停过），就不补了，免得半夜发出来；那段时间的话并进下一次 */
const LATE_MS = 3 * HOUR_MS;
/** 一次最多往回看多久 */
const LONGEST_MS = 48 * HOUR_MS;
/** 没写成、没发出去时，隔几分钟再试，最多这么多次 */
const TRIES = 3;
const RETRY_SEC = 5 * 60;
/** 说明没发出去时隔多久再试 */
const NOTICE_RETRY_SEC = 10 * 60;
/** 同一件做不成的事，多久和主人说一次 */
const TELL_SEC = 7 * 24 * 60 * 60;
const ROLL_EVERY_MS = 5 * 60_000;
/** 一个机器人一天最多写这么多段小结，防止有人拿很吵的群耗光主人的额度 */
const ROLLS_PER_DAY = 100;
/** 比定时请求的时限短，留出写完手上这一份的时间 */
const BUDGET_MS = 200_000;
const LOCK_SEC = 300;
const AT_ONCE = 4;
/** 一条通知里写多少字，飞书这些最多 1800 */
const MAX_NOTICE = 1700;
/** 来回说“不总结我”时，回话不超过一分钟一次 */
const REPLY_GAP_SEC = 60;
/** 一个人一天最多恢复这么多次 */
const RESUMES_PER_DAY = 3;

const isChinese = (text: string) => /\p{Script=Han}/u.test(text);
const textOf = (text: string) => [{ type: 'text' as const, data: { text } }];

/** 群里说的每句话，已经过了违规检查并存好，只在打开了总结时调用。返回 true 是处理了（例如“不总结我”），不再运行流程 */
export async function hearForSummary({ bot, event, communityId }: GroupContext<MessageEvent>): Promise<boolean> {
  const said = messageTextFromMessageEvent(event);
  const wish = said.length > 200 ? null : wishOf(said);
  const userId = event.sender?.userId;
  if (!wish || !userId) return false;
  const who = { botId: bot.id, communityId, userId, name: event.sender.fullName || event.sender.nickname };
  const kv = getKvRedis();
  const before = Boolean((await getGroupMember(who))?.noSummary);
  if (wish === 'resume' && !before) return false;
  // 每次退出都要重写小结，来回改会耗主人的额度。所以限制的是“恢复”，退出永远算数
  const resumed = `groups:resumed:${bot.id}:${communityId}:${userId}`;
  const tooMany = wish === 'resume' && (await kv.incr(resumed, 24 * 60 * 60)) > RESUMES_PER_DAY;
  if (!tooMany) await setNoSummary(who, wish === 'stop');
  const forgotten = `groups:forgotten:${bot.id}:${communityId}:${userId}`;
  if (wish === 'resume') {
    if (!tooMany) await kv.del(forgotten);
  } else if (!before || !(await kv.get(forgotten))) {
    // 还没发出的小结里可能有他说的，分不出来，删掉重写。上次没删成的，再说一次时补上
    await forgetWritten(bot.id, communityId, { unsentOnly: true });
    await kv.set(forgotten, 1, { ex: 48 * 60 * 60 });
  }
  // 已经记下了，回话没发出去也算数
  if ((await kv.set(`groups:no-summary:${bot.id}:${communityId}:${userId}:${wish}`, 1, { nx: true, ex: REPLY_GAP_SEC })) == null) return true;
  const zh = isChinese(said);
  const text =
    wish === 'stop'
      ? zh ? '好的，从现在起，群聊总结会跳过你说的话。改主意了，就在群里说「可以总结我」。' : 'OK. From now on, chat summaries will skip what you say. If you change your mind, say “you can summarize me” here.'
      : tooMany
        ? zh ? '你今天已经改了好几次，请明天再说一次「可以总结我」。在那以前，群聊总结还是会跳过你说的话。' : 'You have changed this several times today. Please say “you can summarize me” again tomorrow. Until then, chat summaries still skip what you say.'
      : zh ? '好的，从现在起，群聊总结会包括你说的话。' : 'OK. From now on, chat summaries will include what you say.';
  await withHistory(bot).reply(event, textOf(text)).catch((e) => console.warn('[groups] answer no-summary failed', { botId: bot.id }, String(e).slice(0, 200)));
  return true;
}

/** 刚过去的那个钟点。时区写错了返回 null */
export function lastTime(time: string, timezone: string, now: number): number | null {
  try {
    for (const days of [0, -1]) {
      const at = zonedTime(dateIn(timezone, days, now), time, timezone);
      if (at !== null && at <= now) return at;
    }
  } catch {
    // 时区写错了
  }
  return null;
}

type Target = Place & { community: Community; name: string; summary: SummarySettings; cleanup: CleanupSettings };

/** 这个机器人要总结哪些群；Discord 是主人挑的频道，只算机器人见过的 */
async function findTargets(config: BotConfig): Promise<Target[]> {
  // 读不到时要抛出：当成没打开，会把进度删掉、把说明再发一遍
  const rows = await db.query<{ community_id: string; json: string }>('SELECT community_id, json FROM community_settings WHERE bot_id = ?', [config.id]);
  const shared = rows.find((r) => r.community_id === SHARED)?.json;
  const own = new Map(rows.map((r) => [r.community_id, r.json]));
  const [communities, channels] = await Promise.all([listCommunities(config.id), config.platform === 'discord' ? listAllChannels(config.id) : []]);
  return communities
    .flatMap((community): Target[] => {
      const { summary, cleanup } = resolveSettings(shared, own.get(community.id));
      if (!summary.enabled) return [];
      const base = { botId: config.id, communityId: community.id, community, summary, cleanup };
      if (config.platform !== 'discord') return [{ ...base, id: community.id, name: community.name }];
      return channels.filter((c) => c.communityId === community.id && summary.channels.includes(c.id)).map((c) => ({ ...base, id: c.id, name: c.name }));
    })
    .slice(0, SUMMARY_MAX_PLACES);
}

type Run = { config: BotConfig; bot: Bot; botSettings: BotSettings; brain: { modelRef: string } | null; now: number; /** now 是从哪一刻算起的 */ started: number; deadline: number };

const WHY: Partial<Record<SummaryOutcome, { zh: string; en: string }>> = {
  quota: { zh: 'AI 的额度用完了，群聊总结先停着，有额度了会自己接着写。', en: 'The AI quota has run out, so chat summaries are paused. They resume on their own once there is quota again.' },
  noAi: { zh: '还没有能用的 AI，群聊总结写不了。到机器人的「自动回复」里添加一个用 AI 回答的，就会开始写。', en: 'There is no AI to write the chat summaries. Add an AI reply to this bot and they will start.' },
  failed: { zh: 'AI 一直没有回答，这次的群聊总结没有写成。下次会一起补上。', en: 'The AI did not answer, so this chat summary was not written. The next one will cover it.' },
  ask: { zh: '现在「有事通知哪里」那边不只你一个人看得到，群聊总结先停着。到控制台的「群管理」里确认一下，就会接着发。', en: 'Other people can also see where your alerts go, so chat summaries are paused. Confirm under Groups in the console to go on.' },
};

/** 做不成的事告诉主人，同一件事一周只说一次 */
async function tellWhy({ bot, botSettings }: Run, outcome: SummaryOutcome): Promise<void> {
  const why = WHY[outcome];
  if (!why) return;
  const key = `groups:summary-told:${bot.id}:${outcome}`;
  if ((await getKvRedis().set(key, 1, { nx: true, ex: TELL_SEC })) == null) return;
  const zh = ownerReadsChinese(bot.name, botSettings);
  if (!(await tellOwner(bot, botSettings, zh ? `⚠️ 机器人「${bot.name}」：${why.zh}` : `⚠️ Your bot (机器人) “${bot.name}”: ${why.en}`))) await getKvRedis().del(key);
}

/** 说明发出去了，而且和现在的设置对得上：发到别处、记录留得更久都要重新说 */
const isTold = (state: SummaryState | undefined, { summary: { to, keepDays } }: Target) => Boolean(state?.since && state.told?.to === to && state.told.keepDays >= keepDays);

/** 说明发出去了才开始总结，只总结这以后说的话 */
async function announce({ config, bot, now, started, botSettings }: Run, target: Target, state: SummaryState | undefined): Promise<void> {
  let { access } = target.community;
  if (!access) access = await recheckAccess(bot, target.communityId);
  // 看不到大家说的话，就没什么可总结的，先不说
  if (access.state === 'out' || withLive(config, access).can.hear === false) return;
  const claim = `groups:summary-notice:${bot.id}:${target.id}`;
  if ((await getKvRedis().set(claim, 1, { nx: true, ex: NOTICE_RETRY_SEC })) == null) return;
  const text = noticeText(target.summary, isChinese(target.name + target.community.name) || ownerReadsChinese(bot.name, botSettings), Boolean(state?.since));
  const sent = await withHistory(bot).sendMessage({ type: 'group', groupId: target.id }, textOf(text)).catch((e) => ({ success: false, error: String(e) }));
  if (sent.success) {
    const { to, keepDays } = target.summary;
    // 从发出去的那一刻算起：排队、发送时说的话，那时大家还没看到说明
    const next = { ...state, since: state?.since || now + Date.now() - started, told: { to, keepDays }, refused: false };
    // 留得更久了：以前说的话还是按以前答应的天数删
    if (state?.told && state.told.keepDays < keepDays) await addPromise(target, state.told.keepDays, now + Date.now() - started);
    await (state ? moveState(target, state, next) : saveState(target, next));
    // 关掉再打开时要马上能重新发；来回改设置的，隔一会儿才再说一次
    if (!state?.since) await getKvRedis().del(claim);
  } else {
    console.warn('[groups] summary notice failed', { botId: bot.id }, String(sent.error).slice(0, 200));
    if (!state) await saveState(target, { since: 0, refused: true });
    else if (!state.refused) await moveState(target, state, { ...state, refused: true });
  }
}

/** 一个群到点了：写好、发出去。Discord 选了好几个频道的一起发给主人 */
async function finish(run: Run, all: (Target & { state: SummaryState })[], until: number): Promise<void> {
  const { bot, botSettings, now, config, brain, deadline } = run;
  const kv = getKvRedis();
  const [{ community, communityId, summary, cleanup }] = all;
  const move = async (x: (typeof all)[number], next: SummaryState) => {
    const ok = await moveState(x, x.state, next);
    if (ok) x.state = next;
    return ok;
  };
  const settle = (x: (typeof all)[number], outcome: SummaryOutcome, covered: boolean) => move(x, { ...x.state, since: covered ? until : x.state.since, handled: until, outcome, at: until, sending: undefined });
  // 上次发到一半程序停了，可能已经发出去了：宁可少发也不重复，写好的在页面上看得到
  const due = all.filter((x) => x.state.sending !== until);
  for (const x of all) if (x.state.sending === until) await settle(x, 'unsent', true);
  if (!due.length) return;
  /** 发之前先占住。写好以后被删掉、关掉了的占不住，不能发 */
  const claim = async ({ x, text }: { x: (typeof all)[number]; text: string }) =>
    (await getFinal(x, until)) === text && (await move(x, { ...x.state, sending: until }));
  const release = (x: (typeof all)[number]) => move(x, { ...x.state, sending: undefined });
  /** 等主人来办的：先记下原因，办好了就接着写，不用等到明天 */
  const wait = async (outcome: SummaryOutcome) => {
    for (const x of due) if (x.state.outcome !== outcome || x.state.at !== until) await move(x, { ...x.state, outcome, at: until });
    await tellWhy(run, outcome);
  };
  const others = summary.to === 'owner' ? seenByOthers(botSettings) : '';
  if (others && others !== summary.seenOk) return wait('ask');
  if (!brain) return wait('noAi');
  const key = `groups:summary:${bot.id}:${communityId}:${until}`;
  if (await kv.get(`${key}:wait`)) return;
  const tryAgain = async () => {
    if ((await kv.incr(`${key}:tries`, 24 * 60 * 60)) >= TRIES) return false;
    await kv.set(`${key}:wait`, 1, { ex: RETRY_SEC });
    return true;
  };

  const done: { x: (typeof due)[number]; text: string | null }[] = [];
  const failed: { x: (typeof due)[number]; why: SummaryOutcome }[] = [];
  for (const x of due) {
    try {
      const from = Math.max(x.state.since, until - LONGEST_MS);
      const mark = await markOf(x);
      let text = await getFinal(x, until);
      if (text === null) {
        text = await writeSummary({ bot: config, modelRef: brain.modelRef, place: x, now, deadline, mark, ...rollLimit(bot.id, now) }, from, until, cleanup);
        // 聊得少的也记下，重试时不用再看一遍
        if (!(await saveFinal(x, text ?? '', until, now, mark))) throw new SummaryBusy();
      }
      done.push({ x, text: text || null });
    } catch (e) {
      if (e instanceof SummaryBusy) return;
      console.warn('[groups] write summary failed', { botId: bot.id }, String(e).slice(0, 200));
      failed.push({ x, why: isQuotaError(e) ? 'quota' : 'failed' });
    }
  }
  if (failed.length) {
    if (await tryAgain()) return;
    for (const { x, why } of failed) await settle(x, why, false);
    await tellWhy(run, failed[0].why);
  }

  // 写的时候可能要几十秒，主人刚好关掉了的不发
  const still = new Map((await findTargets(config)).map((x) => [x.id, x]));
  const ready = done.filter(({ x }) => still.get(x.id)?.summary.to === summary.to);
  for (const { x, text } of ready) if (!text) await settle(x, 'quiet', true);
  const parts = ready.flatMap(({ x, text }) => (text ? [{ x, text }] : []));
  if (!parts.length) return;
  const zh = isChinese(parts.map((p) => p.text).join(''));
  const stamp = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: summary.timezone || botSettings.timezone, month: zh ? 'long' : 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(until);
  // 钉钉要求内容里有“机器人”
  const foot = zh ? `—— 机器人「${bot.name}」用 AI 写的，可能有错` : `— Written by AI, bot (机器人) “${bot.name}”. It may contain mistakes`;

  if (summary.to === 'group') {
    const unsent: typeof parts = [];
    for (const { x, text } of parts) {
      if (!(await claim({ x, text }))) continue;
      const message = `${zh ? `📝 群聊总结（到 ${stamp}）` : `📝 Chat summary (up to ${stamp})`}\n\n${text}\n\n${foot}`;
      const sent = await sendAs(true, () => withHistory(bot).sendMessage({ type: 'group', groupId: x.id }, textOf(message))).catch((e) => ({ success: false, error: String(e) }));
      if (sent.success) await settle(x, 'sent', true);
      else {
        console.warn('[groups] send summary failed', { botId: bot.id }, String(sent.error).slice(0, 200));
        await release(x);
        unsent.push({ x, text });
      }
    }
    if (unsent.length && !(await tryAgain())) for (const { x } of unsent) await settle(x, 'unsent', true);
    return;
  }

  const name = groupLabel(config.platform, community, zh);
  const head = zh ? `📝「${name}」的群聊总结（到 ${stamp}）` : `📝 Chat summary of “${name}” (up to ${stamp})`;
  const discord = config.platform === 'discord';
  /** 每条通知里有哪几段：发出去一条就记好一条，重试时不再发 */
  const messages: (typeof parts)[] = [[]];
  const wordsOf = (some: typeof parts) => [head, ...some.map((p) => `${discord ? `#${groupLabel('discord', p.x, zh, 'channel')}\n` : ''}${p.text}`), foot].join('\n\n');
  for (const p of parts) {
    const last = messages.at(-1)!;
    if (last.length && wordsOf([...last, p]).length > MAX_NOTICE) messages.push([p]);
    else last.push(p);
  }
  const unsent: typeof parts = [];
  for (const planned of messages) {
    const some: typeof parts = [];
    for (const p of planned) if (await claim(p)) some.push(p);
    if (!some.length) continue;
    if (await tellOwner(bot, botSettings, wordsOf(some))) for (const { x } of some) await settle(x, 'sent', true);
    else {
      for (const { x } of some) await release(x);
      unsent.push(...some);
    }
  }
  if (unsent.length && !(await tryAgain())) for (const { x } of unsent) await settle(x, 'unsent', true);
}

/** 今天还能不能再写小结，写好一段记一次 */
const rollLimit = (botId: string, now: number) => {
  const key = `groups:summary-rolls:${botId}:${Math.floor(now / (24 * HOUR_MS))}`;
  return {
    mayRoll: async () => ((await getKvRedis().get<number>(key)) ?? 0) < ROLLS_PER_DAY,
    rolled: () => getKvRedis().incr(key, 48 * 60 * 60),
  };
};

async function runBot(config: BotConfig, rolls: boolean, now: number, started: number, deadline: number): Promise<void> {
  const targets = await findTargets(config);
  const states = await listStates(config.id);
  const ids = new Set(targets.map((x) => x.id));
  for (const id of states.keys()) if (!ids.has(id)) await dropState(config.id, id);
  const bot = targets.length ? adapterRegistry.get(config.platform)?.getOrCreateBot(config) : undefined;
  if (!bot) return;
  const botSettings = await getBotSettings(config.id);
  const run: Run = { config, bot, botSettings, brain: await findBrain(config), now, started, deadline };
  const late = new Set<string>();
  const due = new Map<string, { until: number; some: (Target & { state: SummaryState })[] }>();
  for (const x of targets) {
    const state = states.get(x.id);
    if (!state || !isTold(state, x)) {
      await announce(run, x, state).catch((e) => console.warn('[groups] summary notice failed', { botId: bot.id }, String(e).slice(0, 200)));
      continue;
    }
    const until = lastTime(x.summary.time, x.summary.timezone || botSettings.timezone, now);
    if (until === null || state.since >= until || (state.handled ?? 0) >= until || now - until > LATE_MS) continue;
    late.add(x.id);
    const same = due.get(x.communityId) ?? { until, some: [] };
    same.some.push({ ...x, state });
    due.set(x.communityId, same);
  }
  for (const { until, some } of due.values()) {
    if (Date.now() > deadline) return;
    await finish(run, some, until).catch((e) => console.error('[groups] summary failed', { botId: bot.id }, String(e).slice(0, 200)));
  }

  const { brain } = run;
  const kv = getKvRedis();
  const stopped = `groups:summary-rolls-stopped:${bot.id}`;
  if (!rolls || !brain || (await kv.get(stopped))) return;
  for (const x of targets) {
    const state = states.get(x.id);
    if (!state || !isTold(state, x) || late.has(x.id) || Date.now() > deadline) continue;
    try {
      await rollIfMany({ bot: config, modelRef: brain.modelRef, place: x, now, deadline, mark: await markOf(x), ...rollLimit(bot.id, now) }, Math.max(state.since, now - LONGEST_MS));
    } catch (e) {
      if (e instanceof SummaryBusy) return;
      console.warn('[groups] part of summary failed', { botId: bot.id }, String(e).slice(0, 200));
      // AI 现在用不了，别的群也一样
      await kv.set(stopped, 1, { ex: 60 * 60 });
      if (isQuotaError(e)) await tellWhy(run, 'quota');
      return;
    }
  }
}

/** 页面要的状态 */
export async function summaryReport(config: BotConfig): Promise<SummaryReport> {
  const [targets, states, recent, brain] = await Promise.all([findTargets(config), listStates(config.id), listFinals(config.id), findBrain(config)]);
  return {
    ai: brain !== null,
    places: targets.map((x) => {
      const state = states.get(x.id);
      return { id: x.id, communityId: x.communityId, since: state && isTold(state, x) ? state.since : null, tried: Boolean(state?.refused), outcome: state?.outcome, at: state?.at };
    }),
    recent,
  };
}

/** 定时检查时调用。要自己占住、限时，出错不能抛出 */
export async function sendSummariesIfDue(now = Date.now()): Promise<void> {
  if (tablesMissing()) return;
  const started = Date.now();
  const kv = getKvRedis();
  const lock = 'groups:summaries';
  let held = false;
  try {
    const rows = await db.query<{ bot_id: string }>(`SELECT DISTINCT bot_id FROM community_settings WHERE json LIKE '%"summary":%'`);
    if (!rows.length || !(held = (await kv.set(lock, 1, { nx: true, ex: LOCK_SEC })) != null)) return;
    const deadline = started + BUDGET_MS;
    const rolls = (await kv.set(`groups:summary-rolls:${Math.floor(now / ROLL_EVERY_MS)}`, 1, { nx: true, ex: 60 * 60 })) != null;
    // 做不完时下次接着做；打乱顺序，免得总是轮不到后面的
    const queue = rows.map((r) => ({ id: r.bot_id, order: Math.random() })).sort((a, b) => a.order - b.order);
    const work = async () => {
      for (let next = queue.pop(); next && Date.now() < deadline; next = queue.pop()) {
        const config = await storage.getBot(next.id).catch(() => null);
        if (!isBotOn(config) || !hasCard(config.platform, 'summary')) continue;
        await runBot(config, rolls, now, started, deadline).catch((e) => console.error('[groups] summary failed', { botId: config.id }, String(e).slice(0, 200)));
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } catch (e) {
    if (!noteMissing(e)) console.error('[groups] summaries failed', String(e).slice(0, 200));
  } finally {
    if (held) await kv.del(lock).catch(() => undefined);
  }
}
