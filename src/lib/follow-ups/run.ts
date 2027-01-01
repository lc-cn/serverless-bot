import { randomUUID } from 'node:crypto';
import { adapterRegistry, flowProcessor, type Bot } from '@/core';
import { getUserPermissions } from '@/lib/auth/admin';
import { storage } from '@/lib/persistence';
import { userCanAccessBot } from '@/lib/auth/permissions';
import { clearFailure, reportFailure } from '@/lib/bots/failure-alert';
import { DEFAULT_BOT_SETTINGS, getBotSettings, getChatPausedUntil, type BotSettings, type ChatPeer } from '@/lib/bots/bot-settings';
import { tellBroken, tellWaiting } from '@/lib/bots/owner-notice';
import { isOptedOut } from '@/lib/broadcast/store';
import { carry, compileJob } from '@/lib/canvas/compile';
import { privateEvent, replyingTo } from '@/lib/canvas/run';
import { silentBefore } from '@/lib/canvas/graph';
import { getCanvas } from '@/lib/canvas/store';
import { platformName } from '@/lib/chat/peer-name';
import { withHistory } from '@/lib/chat/record-history';
import { getWaiting, markWaiting, REASONS, WAITING_MS, type WaitingReason } from '@/lib/chat/waiting';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { BotConfig } from '@/types';
import { claim, isSettled, listDue, TOO_LATE_MS, type FollowUp } from './store';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 每分钟每个主人最多做几件，剩下的下一分钟接着做，不会撞上每分钟的发送上限 */
const PER_OWNER = 10;
const BUDGET_MS = 120_000;

type Flow = Extract<FollowUp, { action: 'flow' }>;
type Outcome = { needs: WaitingReason; said: string } | null;

/** 流程、机器人和这个会话都还开着，对方也没有退订 */
async function flowToRun(x: Flow, config: BotConfig, settings: BotSettings) {
  if (settings.paused) return null;
  const canvas = await getCanvas(x.canvasId, x.botId);
  if (!canvas?.enabled || !canvas.graph.nodes.some((n) => n.id === x.node && n.data.kind === 'later')) return null;
  // “没下文再问一句”：他已经填齐资料，或者还在等主人回，再问就不合适了
  if (!x.keeps && silentBefore(canvas.graph, x.node, true)) {
    const waiting = await getWaiting(x.botId, { peerType: 'contact', peerId: x.peerId });
    if ((waiting && waiting.at > Date.now() - WAITING_MS) || (await isSettled(x.botId, x.peerId))) return null;
  }
  if (!userCanAccessBot({ user: { id: canvas.ownerId, permissions: await getUserPermissions(canvas.ownerId) } }, config)) return null;
  if ((await getChatPausedUntil(x.botId, { peerType: 'contact', peerId: x.peerId })) !== null) return null;
  return (await isOptedOut(x.botId, x.peerId).catch(() => false)) ? null : canvas;
}

async function runFlow(x: Flow, bot: Bot, config: BotConfig, settings: BotSettings): Promise<Outcome> {
  const canvas = await flowToRun(x, config, settings);
  if (!canvas) return null;
  const { said, name, values } = x.state;
  const budget = (await getPlatformSettings()).flowProcessBudgetMs;
  const { steps, error } = await flowProcessor.runStandaloneJob(
    compileJob(canvas, config.platform, { after: x.node, later: true }),
    replyingTo(bot, { type: 'private', id: x.peerId, name }),
    privateEvent(config.platform, x.botId, x.peerId, name, said),
    { traceId: randomUUID(), variables: carry(canvas.graph, values, []), flowDeadlineAt: budget > 0 ? Date.now() + budget : undefined },
  );
  if (error) {
    await reportFailure(bot, { at: Date.now(), flowId: canvas.id, error }, settings.alertEmail);
    await tellBroken(bot, settings);
  } else await clearFailure(config.id, [canvas.id]).catch(() => undefined);
  const reasons = steps.flatMap((s) => (s.success ? ((s.data as { needs?: WaitingReason } | undefined)?.needs ?? []) : []));
  const needs = REASONS.find((r) => reasons.includes(r));
  return needs ? { needs, said } : null;
}

async function act(x: FollowUp, config: BotConfig): Promise<void> {
  const adapter = adapterRegistry.get(config.platform);
  if (!adapter) return;
  const bot = adapter.getOrCreateBot(config);
  const settings = await getBotSettings(config.id).catch(() => DEFAULT_BOT_SETTINGS);
  const peer: ChatPeer = { peerType: 'contact', peerId: x.peerId };
  let outcome: Outcome = null;
  if (x.action === 'flow') outcome = await runFlow(x, bot, config, settings);
  else if (x.action === 'remind') outcome = { needs: 'due', said: x.text };
  // 机器人停用了很久才重新启用：话可能已经不合时宜，交给主人决定
  else if (x.dueAt < Date.now() - TOO_LATE_MS) outcome = { needs: 'unsent', said: x.text };
  else {
    const sent = await withHistory(bot)
      .sendMessage({ type: 'private', userId: x.peerId }, [{ type: 'text', data: { text: x.text } }])
      .catch((e) => ({ success: false, error: e instanceof Error ? e.message : String(e) }));
    // 主人以为到点就发了，没发出去一定要让他知道
    if (!sent.success) outcome = { needs: 'unsent', said: `${x.text}\n(${sent.error ?? ''})` };
  }
  if (!outcome) return;
  await markWaiting(config.id, peer, outcome.needs);
  await tellWaiting(bot, settings, { ...peer, name: (await platformName(config, x.peerId)) || x.peerId, reason: outcome.needs, said: outcome.said }, new Set());
}

async function runOne(x: FollowUp): Promise<void> {
  try {
    const config = await storage.getBot(x.botId);
    if (!(await claim(x)) || !isBotOn(config)) return;
    try {
      await act(x, config);
    } catch (e) {
      // 已经占下、不会再发了，至少要让主人知道
      if (x.action !== 'flow') await markWaiting(x.botId, { peerType: 'contact', peerId: x.peerId }, x.action === 'send' ? 'unsent' : 'due');
      throw e;
    }
  } catch (e) {
    console.error('[follow-up] failed', { id: x.id, botId: x.botId }, e);
  }
}

/** 同时做几个主人的 */
const AT_ONCE = 5;

/** 每分钟检查一次，做约好的事 */
export async function runDueFollowUps(): Promise<void> {
  const started = Date.now();
  try {
    const queue = (await listDue(started, PER_OWNER)).sort(() => Math.random() - 0.5);
    const work = async () => {
      for (let mine = queue.pop(); mine; mine = queue.pop()) {
        for (const x of mine) if (Date.now() - started < BUDGET_MS) await runOne(x);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这张表
    console.warn('[follow-up] check failed', e);
  }
}
