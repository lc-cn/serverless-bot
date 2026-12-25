import { cleanExtras } from '@/lib/bots/reply-extras';
import { environments, toMatch } from '@/lib/bots/match-words';
import type { Flow, Job, Step, Trigger } from '@/types';
import { PASS } from '@/core/flow/flow-run-policy';
import { nextOf, passesOn, reach, startOf, type CanvasNode, type Graph } from './graph';

/** 把画布变成引擎能运行的触发器、步骤和流程。只在运行时生成，不存进数据库 */

export type CompilableCanvas = {
  id: string;
  botId: string;
  ownerId: string;
  name: string;
  enabled: boolean;
  graph: Graph;
  createdAt: number;
  updatedAt: number;
};

/** 说到某些词的排在机器人页面的关键词规则前面；处理所有消息的排在规则后面、平时的回复前面 */
const PRIORITY = { words: 40, some: 790, all: 800 };

const NAME = '${event.sender.nickname || ""}';
const SAID = '${event.rawContent || ""}';
/** 页面上写的 {名字}、{原话}，两种语言都认 */
const fill = (text: string) => text.replaceAll(/\{(名字|name)\}/g, () => NAME).replaceAll(/\{(原话|message)\}/g, () => SAID);

/** 发给别人看时写上是哪个群说的 */
const WHO = `${NAME}\${event.groupName ? " (" + event.groupName + ")" : ""}`;
const fillNote = (text: string) => fill(text.replaceAll(/\{(名字|name)\}/g, () => WHO));

/** 写进表达式里的文字：$ 换成转义，免得 ${ 被当成变量 */
const literal = (value: unknown) => JSON.stringify(value).replaceAll('$', '\\u0024');

const ASK = {
  message: SAID,
  join: `${NAME} just joined the group. Follow the instructions above and write what to say.`,
  time: 'Follow the instructions above and write the message to send now.',
};

type Draft = Pick<Step, 'type' | 'config'>;
type CompileOptions = {
  quick?: boolean;
  canvasId?: string;
  /** 从这一步的后面开始：客人答完资料以后接着走 */
  after?: string;
};

/** 有内容才发 */
const sendVariable = (name: string): Draft[] => [
  { type: 'conditional', config: { condition: `String(${name} ?? "").trim() !== ""`, skipNext: 1 } },
  { type: 'send_message', config: { content: `\${String(${name}).slice(0, 4000)}` } },
];

function stepsOf({ id, data: d }: CanvasNode, index: number, event: 'message' | 'join' | 'time', { quick, canvasId = '' }: CompileOptions): (Draft & { goto?: null })[] {
  const saved = `canvas_${index}`;
  switch (d.kind) {
    case 'reply': {
      const texts = d.texts.map((x) => fill(x.trim())).filter(Boolean);
      const extras = cleanExtras(d.extras) ?? {};
      return texts.length > 1
        ? [{ type: 'random_reply', config: { messageType: 'text', replies: texts, ...extras } }]
        : [{ type: 'send_message', config: { messageType: 'text', content: texts[0] ?? '', ...extras } }];
    }
    case 'ai':
      return [
        { type: 'llm_agent', config: { modelId: d.modelId, systemPrompt: fill(d.prompt), userPrompt: ASK[event], saveAs: saved, ...(event === 'message' ? { askOwner: true } : {}) } },
        ...sendVariable(saved),
      ];
    case 'ask':
      return [
        { type: 'ask_customer', config: { canvasId, node: id, items: d.items.map((x) => ({ ...x, label: x.label.trim(), question: x.question.trim() })), saveAs: saved } },
        // 问了就先停在这里，等对方回答
        { type: 'conditional', config: { condition: `${saved} === true` }, goto: null },
      ];
    case 'notify':
      return [{ type: 'send_message', config: { content: fillNote(d.text), target: { type: d.to.type, id: d.to.id.trim() }, ...(event === 'message' ? { aboutSender: true } : {}) } }];
    case 'human':
      return [
        {
          type: 'ask_human',
          config: d.to.id.trim() ? { content: `🔔 ${WHO}: ${SAID}`, target: { type: d.to.type, id: d.to.id.trim() }, aboutSender: true } : {},
        },
      ];
    case 'fetch': {
      const value = (expr: string) => `\${JSON.stringify(${expr} || "")}`;
      const body = `{"text":${value('event.rawContent')},"name":${value('event.sender.nickname')},"userId":${value('event.sender.userId')},"groupId":${value('event.groupId')}}`;
      return [
        { type: 'call_api', config: { url: d.url.trim(), method: 'POST', body, saveAs: saved, responseKind: 'text', timeoutMs: 15_000 } },
        ...sendVariable(saved),
      ];
    }
    case 'wait':
      return [{ type: 'delay', config: { seconds: quick ? 0 : d.seconds } }];
    default:
      return [];
  }
}

/** 先后有依赖的节点排成一列，每个节点都在它的上一步后面 */
function inOrder({ nodes, links }: Graph, start: string): CanvasNode[] {
  const used = reach(links, start);
  const waiting = new Map([...used].map((id) => [id, links.filter((l) => l.to === id && used.has(l.from)).length]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: CanvasNode[] = [];
  const ready = [start];
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    out.push(byId.get(id)!);
    // “是”那边先排，读日志时顺序和画布一致
    for (const l of links.filter((x) => x.from === id).sort((a, b) => a.out.localeCompare(b.out))) {
      const left = waiting.get(l.to)! - 1;
      waiting.set(l.to, left);
      if (left === 0) ready.push(l.to);
    }
  }
  return out;
}

/** 引擎按顺序执行步骤，只会往后跳。节点按先后排好，下一步不挨着时补一个跳转 */
export function compileSteps(graph: Graph, options: CompileOptions = {}): Step[] {
  const start = startOf(graph);
  const first = options.after === undefined ? start.id : nextOf(graph.links, options.after, 'out');
  if (!first) return [];
  const order = inOrder(graph, first);
  const passes = passesOn(graph);
  type Item = Draft & { node: string; goto?: string | null };
  const items: Item[] = [];
  const begins = new Map<string, number>();
  order.forEach((node, i) => {
    begins.set(node.id, items.length);
    const following = order[i + 1]?.id ?? (passes ? PASS : undefined);
    const { data } = node;
    if (data.kind === 'check') {
      const words = literal(data.words.map((w) => w.toLowerCase()));
      const condition = `${words}.some(w => String(event.rawContent || "").toLowerCase().includes(w))`;
      const [yes, no] = (['yes', 'no'] as const).map((out) => nextOf(graph.links, node.id, out) ?? (passes ? PASS : null));
      items.push({ node: node.id, type: 'conditional', config: { condition }, goto: no });
      if (yes !== following) items.push({ node: '', type: 'conditional', config: { condition: 'false' }, goto: yes });
      return;
    }
    for (const step of stepsOf(node, i, start.data.event, options)) items.push({ node: node.id, ...step });
    const next = nextOf(graph.links, node.id, 'out') ?? null;
    if (next !== (following ?? null)) items.push({ node: '', type: 'conditional', config: { condition: 'false' }, goto: next });
  });
  if (passes) {
    begins.set(PASS, items.length);
    items.push({ node: PASS, type: 'conditional', config: { condition: 'true' } });
  }
  return items.map(({ node, type, config, goto }, i) => ({
    id: `${node || 'goto'}:${i}`,
    name: node ? type : 'goto',
    type,
    order: i,
    config: goto === undefined ? config : { ...config, skipNext: (goto === null ? items.length : begins.get(goto)!) - i - 1 },
  }));
}

export function compileJob(canvas: CompilableCanvas, options?: CompileOptions): Job {
  const { id, name, ownerId, createdAt, updatedAt } = canvas;
  return { id: `canvas_job_${id}`, name, enabled: true, ownerId, createdAt, updatedAt, steps: compileSteps(canvas.graph, { ...options, canvasId: id }) };
}

/** 收到消息或有人进群时运行的流程；到点运行的由定时检查处理，返回 null */
export function compileCanvas(canvas: CompilableCanvas): { trigger: Trigger; job: Job; flow: Flow } | null {
  const { id, name, ownerId, createdAt, updatedAt, enabled } = canvas;
  const { event, words, where } = startOf(canvas.graph).data;
  if (event === 'time') return null;
  const base = { name, ownerId, createdAt, updatedAt, enabled };
  const onMessage = event === 'message';
  const trigger: Trigger = {
    ...base,
    id: `canvas_trigger_${id}`,
    eventType: onMessage ? 'message' : 'notice',
    match: toMatch(onMessage ? words : []),
    permission: { allowRoles: ['normal', 'admin', 'owner'], allowEnvironments: onMessage ? environments(where) : ['group'] },
    scope: {
      adapter: { allowBotIds: [canvas.botId] },
      ...(onMessage ? {} : { event: { allowSubTypes: ['group_member_increase'] } }),
    },
  };
  const job = compileJob(canvas);
  const flow: Flow = {
    ...base,
    id,
    eventType: trigger.eventType,
    priority: words.length > 0 ? PRIORITY.words : where === 'all' ? PRIORITY.all : PRIORITY.some,
    triggerIds: [trigger.id],
    targetKind: 'job',
    llmAgentId: null,
    jobIds: [job.id],
    haltLowerPriorityAfterMatch: onMessage,
  };
  return { trigger, job, flow };
}

/** 执行过的步骤对应画布上的哪些节点 */
export function pathOf(steps: { stepId: string }[]): string[] {
  return [...new Set(steps.map((s) => s.stepId.split(':')[0]).filter((id) => id !== 'goto' && id !== PASS))];
}
