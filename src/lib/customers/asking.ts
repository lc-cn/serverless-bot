import { flowProcessor, type Bot } from '@/core';
import { isPassed } from '@/core/flow/flow-run-policy';
import type { FlowExecutionResult } from '@/core/flow/types';
import { carry, compileJob } from '@/lib/canvas/compile';
import { startOf, type Graph } from '@/lib/canvas/graph';
import { getCanvas, type Canvas } from '@/lib/canvas/store';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { withHistory } from '@/lib/chat/record-history';
import { getKvRedis } from '@/lib/data-layer';
import { getPlatformSettings } from '@/lib/platform-settings';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { BotEvent, MessageEvent } from '@/types';
import { answerLater, AskingSchema, isWorthTelling, takeAnswer, withAnswers, type Answer, type Asking, type Other } from './ask';
import { askingKey } from './asking-key';
import { setField } from './profile';

/** 正在问哪位客人的资料、问到哪了。过了这么久没回就不再等 */
const WAIT_SEC = 2 * 60 * 60;
/** “试一试”里隔一会儿就从头来 */
const TRY_WAIT_SEC = 10 * 60;

/** values：开始问之前流程里已经记下的内容 */
type Saved = { canvasId: string; node: string; asking: Asking; values?: Record<string, string>; /** 最近一次答完一项是什么时候 */ at?: number };

/** 只在私聊里问：群里别人也会接话，电话也不该让大家看到 */
function keyOf(event: BotEvent): string | null {
  const peer = resolveChatMemoryPeer(event);
  return peer?.peerType === 'contact' ? askingKey(peer.botId, peer.peerId, peer.platform === 'sandbox') : null;
}

export async function rememberAsking(event: BotEvent, saved: Saved): Promise<void> {
  const key = keyOf(event);
  if (key) await getKvRedis().set(key, JSON.stringify(saved), { ex: event.platform === 'sandbox' ? TRY_WAIT_SEC : WAIT_SEC });
}

/** 答了一项还没填完的记在这里，过一会儿没有下文就告诉主人。只留最近这么多次 */
const OPEN_KEY = 'bots:asking-open';
const OPEN_MAX = 2000;
type Open = { botId: string; peerId: string; at: number };

async function noteOpen(event: BotEvent, at: number): Promise<void> {
  const peer = resolveChatMemoryPeer(event);
  if (event.platform === 'sandbox' || peer?.peerType !== 'contact') return;
  const kv = getKvRedis();
  await kv.rpush(OPEN_KEY, { botId: peer.botId, peerId: peer.peerId, at } satisfies Open).then(() => kv.ltrim(OPEN_KEY, -OPEN_MAX, -1)).catch((e) => console.warn('[ask] note failed', e));
}

/** 答过至少一项，从 quietMs 以前起就没有再答的 */
export async function listAbandoned(now: number, quietMs: number): Promise<(Open & { asking: Asking })[]> {
  const kv = getKvRedis();
  const rows = (await kv.lrange<Open>(OPEN_KEY, 0, -1)).filter((x) => x.at <= now - quietMs && x.at > now - WAIT_SEC * 1000);
  const found: (Open & { asking: Asking })[] = [];
  for (const x of new Map(rows.map((r) => [`${r.botId}\n${r.peerId}`, r])).values()) {
    const raw = await kv.get<string | Saved>(askingKey(x.botId, x.peerId));
    const saved: Saved | null = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!saved?.at || saved.at > now - quietMs) continue;
    const asking = AskingSchema.safeParse(saved.asking).data;
    if (asking && isWorthTelling(asking.got)) found.push({ ...x, asking });
  }
  return found;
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

/** 后面的步骤看到的“原话”带上问到的资料：通知、AI、判断和查系统都用得上。问了称呼的，就用它叫对方 */
export function eventWithAnswers<T extends BotEvent>(event: T, asking: Pick<Asking, 'said' | 'got'>): T {
  const text = withAnswers(asking);
  const callName = asking.got.find((x) => x.key === 'callName')?.value;
  const sender = event.sender && callName ? { ...event.sender, nickname: callName, fullName: callName } : event.sender;
  return { ...event, sender, rawContent: text, content: [{ type: 'text', data: { text } }] };
}

export type Continued =
  /** filled：资料问齐了，要告诉主人的内容 */
  | { results: FlowExecutionResult[]; filled?: string }
  /**
   * 这句话交给 without 以外的流程回答，用 event 代替原来的那条。
   * 回答完再调用 after，接着问；没人回答时告诉对方，返回 true 表示要主人来回
   */
  | { without: string; event?: MessageEvent; filled?: string; after?: (answered: boolean) => Promise<boolean> };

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

/** 又说了一遍开始时的词，例如“预约”“我要预约” */
const startsOver = (graph: Graph, text: string) => {
  const bare = (x: string) => x.trim().toLowerCase().replace(/^[我想要再]+/, '').replace(/[\s。.!！~～]+$/, '');
  return startOf(graph).data.words.some((w) => bare(w) === bare(text));
};

/** 正在问资料时，这句话先当成回答。没有在问时返回 null */
export async function continueAsking(bot: Bot, event: MessageEvent, isOther: (canvasId: string) => Other | undefined, traceId: string): Promise<Continued | null> {
  if (!(await readAsking(event))) return null;
  const started = Date.now();
  const say = async (text: string) => {
    if (event.platform !== 'sandbox' && !(await allowBotAction(bot.ownerId || 'global'))) throw new Error('too many bot actions this minute');
    const sent = await withHistory(bot).reply(event, [{ type: 'text', data: { text } }]);
    if (!sent.success) throw new Error(sent.error || 'send failed');
  };
  /** 重试会从头开始问，所以不重试；没发出去时客人再说一次就接着问 */
  const result = (canvasId: string, error?: string, jobs: FlowExecutionResult['jobs'] = []): { results: FlowExecutionResult[] } => ({
    results: [{ flowId: canvasId, matched: true, executed: true, jobs, error, noRetry: true, duration: Date.now() - started }],
  });

  const next = await inTurn(event, async (): Promise<Continued | { canvas: Canvas; node: string; asking: Omit<Asking, 'left'>; values: Saved['values'] } | null> => {
    const saved = await readAsking(event);
    if (!saved) return null;
    const { canvasId, node } = saved;
    const canvas = await getCanvas(canvasId, event.botId);
    // 主人停用、删除了流程，或者删掉了这一步
    if (!canvas?.enabled || !canvas.graph.nodes.some((n) => n.id === node && n.data.kind === 'ask')) {
      await forgetAsking(event);
      return null;
    }
    const text = messageTextFromMessageEvent(event).trim();
    const turn = takeAnswer(saved.asking, text, startsOver(canvas.graph, text) ? 'again' : isOther(canvasId), startOf(canvas.graph).data.timezone || undefined);
    if (turn.do === 'aside') {
      const { asking } = turn;
      const [item] = saved.asking.left;
      if (!asking) await forgetAsking(event);
      return {
        without: canvasId,
        after: async (answered: boolean) => {
          if (asking) {
            // 刚才的回答可能又开始问别的，或者把主人叫来了
            if (!sameSpot(saved, await readAsking(event))) return false;
            await rememberAsking(event, { ...saved, asking });
          }
          if (!answered) await say(answerLater(item, Boolean(asking)));
          else if (asking) await say(item.question);
          return !answered;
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
        await rememberAsking(event, { ...saved, asking: turn.asking, ...(turn.saved ? { at: started } : {}) });
        if (turn.saved) await noteOpen(event, started);
        return result(canvasId);
      }
    } catch (e) {
      return result(canvasId, e instanceof Error ? e.message : String(e));
    }
    await forgetAsking(event);
    return { canvas, node, asking: turn.asking, values: saved.values };
  });
  if (!next || !('canvas' in next)) return next;

  const budget = (await getPlatformSettings()).flowProcessBudgetMs;
  const done = await flowProcessor.runStandaloneJob(compileJob(next.canvas, event.platform, { after: next.node }), bot, eventWithAnswers(event, next.asking), {
    variables: carry(next.canvas.graph, next.values, next.asking.got),
    traceId,
    flowDeadlineAt: budget > 0 ? Date.now() + budget : undefined,
  });
  const { results } = result(next.canvas.id, done.error, [done]);
  results[0].rateLimited = done.rateLimited;
  // 走到没有下一步的分支，按平时的方式回答
  const filled = isWorthTelling(next.asking.got) ? withAnswers(next.asking) : undefined;
  return isPassed(results[0]) ? { without: next.canvas.id, event: eventWithAnswers(event, next.asking), filled } : { results, filled };
}
