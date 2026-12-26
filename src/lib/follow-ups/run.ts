import { randomUUID } from 'node:crypto';
import { adapterRegistry, flowProcessor, type Bot } from '@/core';
import { getUserPermissions, storage } from '@/lib/persistence';
import { userCanAccessBot } from '@/lib/auth/permissions';
import { clearFailure, reportFailure } from '@/lib/bots/failure-alert';
import { DEFAULT_BOT_SETTINGS, getBotSettings, getChatPausedUntil, type BotSettings, type ChatPeer } from '@/lib/bots/bot-settings';
import { tellBroken, tellWaiting } from '@/lib/bots/owner-notice';
import { isOptedOut } from '@/lib/broadcast/store';
import { carry, compileJob } from '@/lib/canvas/compile';
import { privateEvent, replyingTo } from '@/lib/canvas/run';
import { getCanvas } from '@/lib/canvas/store';
import { platformName } from '@/lib/chat/peer-name';
import { withHistory } from '@/lib/chat/record-history';
import { markWaiting, REASONS, type WaitingReason } from '@/lib/chat/waiting';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { BotConfig } from '@/types';
import { claim, listDue, type FollowUp } from './store';
import '@/adapters';

/** 晚了这么久才轮到（例如服务停过），流程里的不再发，免得说得莫名其妙 */
const TOO_LATE_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;
/** 每分钟每个主人最多做几件，剩下的下一分钟接着做，不会撞上每分钟的发送上限 */
const PER_OWNER = 10;
const BUDGET_MS = 120_000;

type Flow = Extract<FollowUp, { action: 'flow' }>;
type Outcome = { needs: WaitingReason; said: string } | null;

/** 流程、机器人和这个会话都还开着，对方也没有退订 */
async function flowToRun(x: Flow, config: BotConfig, settings: BotSettings) {
  if (settings.paused || x.dueAt < Date.now() - TOO_LATE_MS) return null;
  const canvas = await getCanvas(x.canvasId, x.botId);
  if (!canvas?.enabled || !canvas.graph.nodes.some((n) => n.id === x.node && n.data.kind === 'later')) return null;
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
  else {
    const sent = await withHistory(bot)
      .sendMessage({ type: 'private', userId: x.peerId }, [{ type: 'text', data: { text: x.text } }])
      .catch((e) => ({ success: false, error: e instanceof Error ? e.message : String(e) }));
    // 主人以为到点就发了，没发出去一定要让他知道
    if (!sent.success) outcome = { needs: 'unsent', said: `${x.text}\n(${sent.error ?? ''})` };
  }
  if (!outcome) return;
  await markWaiting(config.id, peer, outcome.needs);
  await tellWaiting(bot, settings, { ...peer, name: (await platformName(config, x.peerId)) || x.peerId, reason: outcome.needs, said: outcome.said }, false);
}

/** 每分钟检查一次，做约好的事 */
export async function runDueFollowUps(): Promise<void> {
  const started = Date.now();
  try {
    const due = await listDue(started, BATCH);
    const bots = new Map<string, BotConfig | null>();
    const done = new Map<string, number>();
    for (const x of due) {
      if (Date.now() - started > BUDGET_MS) return;
      if (!bots.has(x.botId)) bots.set(x.botId, await storage.getBot(x.botId));
      const config = bots.get(x.botId);
      // 停用的机器人：流程里的不做了，主人约的等它重新启用
      if (!config?.enabled && x.action !== 'flow') continue;
      const owner = config?.ownerId || 'global';
      if ((done.get(owner) ?? 0) >= PER_OWNER) continue;
      try {
        if (!(await claim(x))) continue;
        if (!config?.enabled) continue;
        done.set(owner, (done.get(owner) ?? 0) + 1);
        await act(x, config);
      } catch (e) {
        console.error('[follow-up] failed', { id: x.id, botId: x.botId }, e);
      }
    }
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这张表
    console.warn('[follow-up] check failed', e);
  }
}
