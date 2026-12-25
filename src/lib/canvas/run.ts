import { randomUUID } from 'node:crypto';
import { adapterRegistry, flowProcessor, type Bot } from '@/core';
import type { JobResult } from '@/core/flow';
import { isPassed } from '@/core/flow/flow-run-policy';
import { getUserPermissions, storage } from '@/lib/persistence';
import { userCanAccessBot } from '@/lib/auth/permissions';
import { clearFailure, reportFailure } from '@/lib/bots/failure-alert';
import { TIMED_EVENT_PREFIX } from '@/lib/bots/chatter-limit';
import { getBotSettings, isBotPaused, DEFAULT_BOT_SETTINGS } from '@/lib/bots/bot-settings';
import { Matcher } from '@/core/flow/matcher';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { toMatch } from '@/lib/bots/match-words';
import { getPlatformSettings } from '@/lib/platform-settings';
import { isScheduledTaskDue } from '@/lib/runtime/cron-due';
import { SandboxBot } from '@/lib/sandbox/sandbox-bot';
import { toCron } from '@/lib/shared/schedule-time';
import type { BotEvent, MessageEvent, NoticeEvent, SendTarget } from '@/types';
import { platformName } from '@/lib/chat/peer-name';
import { compileJob, pathOf } from './compile';
import { startOf, type Graph, type Recipient } from './graph';
import { claimTimedRun, listTimedCanvases, type Canvas } from './store';
import '@/adapters';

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

/** 到点运行没有可以回复的消息，“回复”改成直接发给收件人 */
const replyingTo = (bot: Bot, to: Recipient): Bot =>
  new Proxy(bot, {
    get(target, prop) {
      if (prop === 'reply') return (_event: BotEvent, message: MessageEvent['content']) => target.sendMessage(targetOf(to), message);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

async function runTimed(canvas: Canvas): Promise<string | undefined> {
  const config = await storage.getBot(canvas.botId);
  if (!config?.enabled || (await isBotPaused(config.id))) return 'bot_missing_or_disabled';
  const owner = { id: canvas.ownerId, permissions: await getUserPermissions(canvas.ownerId) };
  if (!userCanAccessBot({ user: owner }, config)) return 'bot_owner_mismatch';
  const adapter = adapterRegistry.get(config.platform);
  if (!adapter) return 'no_adapter';

  const { to } = startOf(canvas.graph).data;
  const bot = adapter.getOrCreateBot(config);
  const budget = (await getPlatformSettings()).flowProcessBudgetMs;
  const name = to.type === 'group' ? '' : await platformName(config, to.id.trim());
  const { error } = await flowProcessor.runStandaloneJob(compileJob(canvas), replyingTo(bot, to), timedEvent(config.platform, config.id, to, name), {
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

/** 每分钟检查一次，运行到点的画布 */
export async function runDueCanvases(): Promise<{ checked: number; ran: string[]; errors: { id: string; error: string }[] }> {
  const canvases = await listTimedCanvases();
  const ran: string[] = [];
  const errors: { id: string; error: string }[] = [];
  for (const canvas of canvases) {
    const { at, timezone } = startOf(canvas.graph).data;
    if (!isScheduledTaskDue(toCron(at), timezone, canvas.lastRunAt, canvas.createdAt)) continue;
    try {
      if (!(await claimTimedRun(canvas, Date.now()))) continue;
      const error = await runTimed(canvas);
      if (error) errors.push({ id: canvas.id, error });
      else ran.push(canvas.id);
    } catch (e) {
      errors.push({ id: canvas.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { checked: canvases.length, ran, errors };
}

export type TryResult = {
  /** 没有说到开头设定的词 */
  matched: boolean;
  /** 走过的节点，不包括开头 */
  path: string[];
  sent: { text: string; image?: string; buttons?: ReplyButton[]; elsewhere: boolean }[];
  /** 走到没有下一步的分支，接着按平时的方式回答 */
  passed: boolean;
  error?: string;
};

/** 不保存、不发到聊天平台，看这张图会怎么走 */
export async function tryCanvas(input: {
  graph: Graph;
  bot: { id: string; name: string; ownerId: string };
  text: string;
  name: string;
}): Promise<TryResult> {
  const { graph, bot: config, text, name } = input;
  const { event: when, words, to } = startOf(graph).data;
  const base = { id: `try:${randomUUID()}`, platform: 'sandbox', botId: config.id, timestamp: Date.now(), raw: {} };
  // web 不对应任何会话：每次试都从头开始，也不写进聊天记录
  const sender = { userId: 'web', nickname: name, role: 'normal' as const };
  const event: MessageEvent | NoticeEvent =
    when === 'join'
      ? { ...base, type: 'notice', subType: 'group_member_increase', sender, groupId: 'try' }
      : when === 'time'
        ? { ...timedEvent('sandbox', config.id, to, name), subType: 'private', groupId: undefined, sender }
        : { ...base, type: 'message', subType: 'private', messageId: base.id, sender, content: [{ type: 'text', data: { text } }], rawContent: text };
  if (when === 'message' && !Matcher.match(event, toMatch(words))) return { matched: false, path: [], sent: [], passed: false };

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
  const result: JobResult = await flowProcessor.runStandaloneJob(compileJob(canvas, { quick: true }), bot, event, { traceId: base.id });
  return {
    matched: true,
    path: pathOf(result.steps),
    sent: sandbox.outboundCaptures.map((o, i) => ({ text: o.text, image: o.image, buttons: o.buttons, elsewhere: !replies.has(i) })),
    passed: isPassed({ flowId: canvas.id, matched: true, executed: true, jobs: [result], duration: 0 }),
    error: result.steps.find((s) => !s.success)?.error ?? result.error,
  };
}
