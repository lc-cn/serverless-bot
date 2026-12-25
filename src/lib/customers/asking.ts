import { flowProcessor, type Bot } from '@/core';
import { PASS } from '@/core/flow/flow-run-policy';
import type { FlowExecutionResult } from '@/core/flow/types';
import { compileJob } from '@/lib/canvas/compile';
import { getCanvas } from '@/lib/canvas/store';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import { getKvRedis } from '@/lib/data-layer';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { BotEvent, MessageEvent } from '@/types';
import { AskingSchema, takeAnswer, withAnswers, type Answer, type Asking } from './ask';
import { setField } from './profile';

/** 正在问哪位客人的资料、问到哪了。过了这么久没回就不再等 */
const WAIT_SEC = 2 * 60 * 60;
/** “试一试”里隔一会儿就从头来 */
const TRY_WAIT_SEC = 10 * 60;

type Saved = { canvasId: string; node: string; asking: Asking };

/** 只在私聊里问：群里别人也会接话，电话也不该让大家看到 */
function keyOf(event: BotEvent): string | null {
  const peer = resolveChatMemoryPeer(event);
  return peer?.peerType === 'contact' ? `bots:asking:${peer.platform}:${peer.botId}:${peer.peerId}` : null;
}

export async function rememberAsking(event: BotEvent, saved: Saved): Promise<void> {
  const key = keyOf(event);
  if (key) await getKvRedis().set(key, JSON.stringify(saved), { ex: event.platform === 'sandbox' ? TRY_WAIT_SEC : WAIT_SEC });
}

export async function forgetAsking(event: BotEvent): Promise<void> {
  const key = keyOf(event);
  if (key) await getKvRedis().del(key).catch((e) => console.warn('[ask] forget failed', e));
}

async function readAsking(event: BotEvent): Promise<Saved | null> {
  const key = keyOf(event);
  const raw = key ? await getKvRedis().get<string | Saved>(key).catch(() => null) : null;
  if (!raw) return null;
  const saved: Saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return AskingSchema.safeParse(saved.asking).success ? saved : null;
}

/** 写进客户资料。没存成不影响接着问，结果照样会发给主人 */
export async function saveAnswer(event: BotEvent, { key, label, value }: Answer): Promise<void> {
  const peer = resolveChatMemoryPeer(event);
  if (event.platform === 'sandbox' || peer?.peerType !== 'contact') return;
  const custom = key === 'custom';
  await setField(peer.botId, peer.peerId, { key: custom ? `custom:${label}` : key, label: custom ? label : '', value, source: 'bot' }).catch((e) =>
    console.warn('[ask] save field failed', e),
  );
}

/** 后面的步骤看到的“原话”带上问到的资料：通知、AI、判断和查系统都用得上 */
export function eventWithAnswers<T extends BotEvent>(event: T, asking: Pick<Asking, 'said' | 'got'>): T {
  const text = withAnswers(asking);
  return { ...event, rawContent: text, content: [{ type: 'text', data: { text } }] };
}

export type Continued =
  | { results: FlowExecutionResult[] }
  /** 这句话按平时的方式回答；回答完再调用 askAgain */
  | { askAgain?: () => Promise<void> };

/** 连着发来两句时排队：后一句等前一句问出下一项再处理，才不会都当成同一项的回答 */
async function inTurn<T>(event: BotEvent, work: () => Promise<T>): Promise<T> {
  const lock = `${keyOf(event)}:lock`;
  const kv = getKvRedis();
  let mine = false;
  for (let i = 0; i < 25 && !mine; i++) {
    if (i) await new Promise((r) => setTimeout(r, 200));
    mine = Boolean(await kv.set(lock, 1, { nx: true, ex: 20 }).catch(() => true));
  }
  try {
    return await work();
  } finally {
    if (mine) await kv.del(lock).catch(() => undefined);
  }
}

const sameSpot = (a: Saved, b: Saved | null) =>
  a.canvasId === b?.canvasId && a.node === b.node && a.asking.misses === b.asking.misses && a.asking.left.length === b.asking.left.length;

/** 正在问资料时，这句话先当成回答。没有在问时返回 null */
export async function continueAsking(bot: Bot, event: MessageEvent, isOther: () => Promise<boolean>, traceId: string): Promise<Continued | null> {
  if (!(await readAsking(event))) return null;
  const started = Date.now();
  const say = async (text: string) => {
    const sent = await withHistory(bot).reply(event, [{ type: 'text', data: { text } }]);
    if (!sent.success) throw new Error(sent.error || 'send failed');
  };
  /** 重试会从头开始问，所以不重试；没发出去时客人再说一次就接着问 */
  const result = (canvasId: string, error?: string, jobs: FlowExecutionResult['jobs'] = []): Continued => ({
    results: [{ flowId: canvasId, matched: true, executed: true, jobs, error, noRetry: true, duration: Date.now() - started }],
  });

  const next = await inTurn(event, async () => {
    const saved = await readAsking(event);
    if (!saved) return null;
    const { canvasId, node } = saved;
    const canvas = await getCanvas(canvasId, event.botId);
    // 主人停用、删除了流程，或者删掉了这一步
    if (!canvas?.enabled || !canvas.graph.nodes.some((n) => n.id === node && n.data.kind === 'ask')) {
      await forgetAsking(event);
      return null;
    }
    const turn = takeAnswer(saved.asking, messageTextFromMessageEvent(event), await isOther());
    if (turn.do === 'aside') {
      const { asking } = turn;
      if (!asking) {
        await forgetAsking(event);
        return {};
      }
      return {
        askAgain: async () => {
          // 刚才的回答可能又开始问别的，或者把主人叫来了
          if (!sameSpot(saved, await readAsking(event))) return;
          await say(asking.left[0].question);
          await rememberAsking(event, { canvasId, node, asking });
        },
      };
    }
    try {
      if (turn.do === 'cancel') {
        await say(turn.say);
        await forgetAsking(event);
        return result(canvasId);
      }
      if (turn.saved) await saveAnswer(event, turn.saved);
      if (turn.do === 'ask') {
        await say(turn.say);
        await rememberAsking(event, { canvasId, node, asking: turn.asking });
        return result(canvasId);
      }
    } catch (e) {
      return result(canvasId, e instanceof Error ? e.message : String(e));
    }
    await forgetAsking(event);
    return { canvas, node, asking: turn.asking };
  });
  if (!next || !('canvas' in next)) return next;

  const budget = (await getPlatformSettings()).flowProcessBudgetMs;
  const done = await flowProcessor.runStandaloneJob(compileJob(next.canvas, { after: next.node }), bot, eventWithAnswers(event, next.asking), {
    traceId,
    flowDeadlineAt: budget > 0 ? Date.now() + budget : undefined,
  });
  // 走到没有下一步的分支时没有别的要做
  return result(next.canvas.id, done.error, [{ ...done, steps: done.steps.filter((s) => !s.stepId.startsWith(`${PASS}:`)) }]);
}
