import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { adapterRegistry, flowProcessor, type Bot } from '@/core';
import type { JobResult } from '@/core/flow';
import { isPassed } from '@/core/flow/flow-run-policy';
import { getUserPermissions } from '@/lib/auth/admin';
import { storage } from '@/lib/persistence';
import { userCanAccessBot } from '@/lib/auth/permissions';
import { clearFailure, reportFailure } from '@/lib/bots/failure-alert';
import { TIMED_EVENT_PREFIX } from '@/lib/bots/chatter-limit';
import { getBotSettings, isBotPaused, DEFAULT_BOT_SETTINGS } from '@/lib/bots/bot-settings';
import { Matcher } from '@/core/flow/matcher';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { toMatch } from '@/lib/bots/match-words';
import { followsByMessage } from '@/lib/bots/platform-abilities';
import { getPlatformSettings } from '@/lib/platform-settings';
import { latestDueAt, LATE_MS } from '@/lib/runtime/cron-due';
import { saveLate } from '@/lib/notices/outbox';
import { tellTrouble } from '@/lib/notices/tell';
import { usableBot } from '@/lib/notices/deliver';
import { SandboxBot } from '@/lib/sandbox/sandbox-bot';
import { toCron } from '@/lib/shared/schedule-time';
import type { BotEvent, MessageEvent, NoticeEvent, RequestEvent, SendTarget } from '@/types';
import { AskingSchema, takeAnswer } from '@/lib/customers/ask';
import { eventWithAnswers } from '@/lib/customers/asking';
import { platformName } from '@/lib/chat/peer-name';
import { carry, compileJob, pathOf } from './compile';
import { startOf, type Graph, type Recipient } from './graph';
import { claimTimedRun, listTimedCanvases, type Canvas } from './store';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { isOptedOut } from '@/lib/broadcast/store';

const targetOf = ({ type, id }: Recipient): SendTarget =>
  type === 'group' ? { type, groupId: id.trim() } : { type, userId: id.trim() };

/** 到点运行时没有人说话，当成收件人那边的一条空消息，AI 能接上和他的聊天记录 */
function timedEvent(platform: string, botId: string, to: Recipient, name: string): MessageEvent {
  const group = to.type === 'group';
  return {
    id: `${TIMED_EVENT_PREFIX}${randomUUID()}`,
    messageId: '',
    type: 'message',
    subType: to.type,
    platform,
    botId,
    timestamp: Date.now(),
    sender: { userId: group ? 'scheduled_task' : to.id.trim(), nickname: name, role: 'normal' },
    groupId: group ? to.id.trim() : undefined,
    content: [],
    rawContent: '',
    raw: {},
  };
}

/** 过一段时间接着走流程时，当成对方当时说的那句话 */
export const privateEvent = (platform: string, botId: string, peerId: string, name: string, said: string): MessageEvent => ({
  ...timedEvent(platform, botId, { type: 'private', id: peerId, name }, name),
  content: said ? [{ type: 'text', data: { text: said } }] : [],
  rawContent: said,
});

/** 到点运行没有可以回复的消息，“回复”改成直接发给收件人 */
export const replyingTo = (bot: Bot, to: Recipient): Bot =>
  new Proxy(bot, {
    get(target, prop) {
      if (prop === 'reply') return (_event: BotEvent, message: MessageEvent['content']) => target.sendMessage(targetOf(to), message);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/** 补发时也用它 */
export async function runTimed(canvas: Canvas): Promise<string | undefined> {
  const config = await storage.getBot(canvas.botId);
  const bot = await usableBot(config, canvas.ownerId);
  if (!config || typeof bot === 'string') return String(bot);

  const { to } = startOf(canvas.graph).data;
  // 回复过“退订”的人不发，和自动消息一样
  if (to.type === 'private' && (await isOptedOut(config.id, to.id.trim()).catch(() => false))) return;
  const budget = (await getPlatformSettings()).flowProcessBudgetMs;
  const name = to.type === 'group' ? '' : await platformName(config, to.id.trim());
  const { error } = await flowProcessor.runStandaloneJob(compileJob(canvas, config.platform), replyingTo(bot, to), timedEvent(config.platform, config.id, to, name), {
    traceId: randomUUID(),
    flowDeadlineAt: budget > 0 ? Date.now() + budget : undefined,
  });
  if (!error) await clearFailure(config.id, [canvas.id]).catch(() => undefined);
  else {
    const settings = await getBotSettings(config.id).catch(() => DEFAULT_BOT_SETTINGS);
    await reportFailure(bot, { at: Date.now(), flowId: canvas.id, error }, settings.alertEmail);
  }
  return error;
}

/** 一次最多同时运行几张 */
const MAX_RUNNING = 5;

/** 每分钟检查一次，运行到点的画布。晚了太久的不运行，告诉主人 */
export async function runDueCanvases(now = Date.now()): Promise<{ checked: number; ran: string[]; errors: { id: string; error: string }[] }> {
  const canvases = await listTimedCanvases();
  const ran: string[] = [];
  const errors: { id: string; error: string }[] = [];
  const due = canvases.flatMap((canvas) => {
    const { at, timezone } = startOf(canvas.graph).data;
    const dueAt = latestDueAt(toCron(at), timezone, canvas.lastRunAt ?? canvas.createdAt, now);
    return dueAt === null ? [] : [{ canvas, dueAt }];
  });
  const runOne = async (canvas: Canvas, dueAt: number) => {
    if (!(await claimTimedRun(canvas, now))) return;
    // 主人自己停的：不发、不提醒，恢复后也不补
    if (typeof (await usableBot(await storage.getBot(canvas.botId), canvas.ownerId)) === 'string') return;
    if (now - dueAt > LATE_MS) {
      const source = { kind: 'canvas' as const, id: canvas.id };
      await saveLate({ botId: canvas.botId, source, key: String(dueAt), body: null, expiresAt: dueAt + LATE_MS }).catch((e) => console.warn('[canvas] save late failed', { id: canvas.id }, String(e).slice(0, 200)));
      return void (await tellTrouble({ botId: canvas.botId, ownerId: canvas.ownerId, source, name: canvas.name, trouble: 'late' }));
    }
    const error = await runTimed(canvas);
    if (error) errors.push({ id: canvas.id, error });
    else ran.push(canvas.id);
  };
  const work = async () => {
    for (let next = due.shift(); next; next = due.shift()) {
      const { canvas, dueAt } = next;
      await runOne(canvas, dueAt).catch((e) => errors.push({ id: canvas.id, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  await Promise.all(Array.from({ length: MAX_RUNNING }, work));
  return { checked: canvases.length, ran, errors };
}

/** 问到哪一步的哪一项 */
export const TryWaitingSchema = z.object({ node: z.string(), asking: AskingSchema, values: z.record(z.string(), z.string().max(4000)).optional() });
export type TryWaiting = z.infer<typeof TryWaitingSchema>;

export type TryResult = {
  /** 没有说到开头设定的词 */
  matched: boolean;
  /** 走过的节点，不包括开头 */
  path: string[];
  sent: { text: string; image?: string; buttons?: ReplyButton[]; elsewhere: boolean }[];
  /** 在问资料，等对方回答。下一句话要把它带回来 */
  waiting?: TryWaiting;
  /** 走到没有下一步的分支，接着按平时的方式回答 */
  passed: boolean;
  error?: string;
};

/** 不保存、不发到聊天平台，看这张图会怎么走 */
export async function tryCanvas(input: {
  graph: Graph;
  bot: { id: string; name: string; platform: string; ownerId: string };
  text: string;
  name: string;
  /** 假装在哪个群 */
  group?: string;
  waiting?: TryWaiting;
  /** 假装这几个判断是“是”或“否” */
  pretend?: Record<string, boolean>;
}): Promise<TryResult> {
  const { graph, bot: config, text, name, waiting, pretend } = input;
  const { event: when, words, match, where, to } = startOf(graph).data;
  const base = { id: `try:${randomUUID()}`, platform: 'sandbox', botId: config.id, timestamp: Date.now(), raw: {} };
  // web 不对应任何会话：每次试都从头开始，也不写进聊天记录
  const sender = { userId: 'web', nickname: name, role: 'normal' as const };
  const message: MessageEvent = { ...base, type: 'message', subType: 'private', messageId: base.id, sender, content: [{ type: 'text', data: { text } }], rawContent: text };
  const inGroup = { groupId: 'try', groupName: input.group };
  let event: MessageEvent | NoticeEvent | RequestEvent = message;
  if (when === 'time') event = { ...timedEvent('sandbox', config.id, to, name), subType: 'private', groupId: undefined, sender };
  else if (when === 'message') event = where === 'group' ? { ...message, ...inGroup, subType: 'group' } : message;
  else if (when === 'request') event = { ...base, ...inGroup, type: 'request', subType: 'group_join', sender, comment: text, flag: 'try' };
  else if (when !== 'follow' || !followsByMessage(config.platform)) {
    event = { ...base, type: 'notice', subType: 'custom', sender, ...(['join', 'leave', 'added'].includes(when) ? inGroup : {}), extra: { event_key: words[0] ?? '' } };
  }
  let after: string | undefined;
  let variables: Record<string, string> = {};
  if (waiting) {
    const turn = takeAnswer(waiting.asking, text);
    const { node, values } = waiting;
    const say = (text: string, next?: TryWaiting): TryResult => ({ matched: true, path: [waiting.node], sent: [{ text, elsewhere: false }], passed: false, waiting: next });
    if (turn.do === 'cancel') return say(turn.say);
    if (turn.do === 'ask') return say(turn.say, { node, asking: turn.asking, values });
    // 说的是别的：真的聊天里会按平时的方式回答，再问一遍
    if (turn.do === 'aside') return { matched: true, path: [waiting.node], sent: [], passed: true, waiting: turn.asking && { node, asking: turn.asking, values } };
    event = eventWithAnswers(event as MessageEvent, turn.asking);
    after = node;
    variables = carry(graph, values, turn.asking.got);
  } else if (when === 'message' && !Matcher.match(event, toMatch(words, match))) return { matched: false, path: [], sent: [], passed: false };

  const now = Date.now();
  const sandbox = new SandboxBot({ ...config, platform: 'sandbox', enabled: true, config: { captureOutbound: true }, createdAt: now, updatedAt: now });
  const canvas = { id: 'try', botId: config.id, ownerId: config.ownerId, name: 'try', enabled: true, graph, createdAt: now, updatedAt: now };
  /** “回复”打上记号，和发给别人的区分开 */
  const replies = new Set<number>();
  const bot = new Proxy(sandbox as Bot, {
    get(target, prop) {
      if (prop === 'reply') {
        return (_event: BotEvent, message: MessageEvent['content']) => {
          replies.add(sandbox.outboundCaptures.length);
          return target.sendMessage({ type: 'private', userId: 'try' }, message);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const result: JobResult = await flowProcessor.runStandaloneJob(compileJob(canvas, config.platform, { quick: true, after, pretend }), bot, event, { traceId: base.id, variables });
  return {
    matched: true,
    path: pathOf(result.steps),
    sent: sandbox.outboundCaptures.map((o, i) => ({ text: o.text, image: o.image, buttons: o.buttons, elsewhere: !replies.has(i) })),
    waiting: result.steps.map((s) => (s.data as { waiting?: TryWaiting } | undefined)?.waiting).findLast(Boolean),
    passed: isPassed({ flowId: canvas.id, matched: true, executed: true, jobs: [result], duration: 0 }),
    error: result.steps.find((s) => !s.success)?.error ?? result.error,
  };
}
