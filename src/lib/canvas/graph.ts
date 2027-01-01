import { z } from 'zod';
import { MATCHES, toMatch } from '@/lib/bots/match-words';
import { cleanExtras, DraftExtrasSchema, type ReplyExtras } from '@/lib/bots/reply-extras';
import { UNITS } from '@/lib/follow-ups/due';
import { canForward, canModerate, canPush, canRecall, followsByMessage, hasGroups, knowsRoles, sendsMedia, tells } from '@/lib/bots/platform-abilities';
import { AskItemSchema, goodAsks, MAX_ASKS, type AskItem } from '@/lib/customers/ask';
import { isPast, REPEATS } from '@/lib/shared/schedule-time';

/** 画布上的流程：节点和连线。浏览器和服务端共用 */

export const MAX_NODES = 50;
const text = (max: number) => z.string().max(max);
const WordsSchema = z.array(z.string().trim().min(1).max(200)).max(20);
const RecipientSchema = z.object({ type: z.enum(['private', 'group']), id: text(200), name: text(200) });
export type Recipient = z.infer<typeof RecipientSchema>;

/** 能从哪些事开始，常用的在前面。除了 message 和 time，叫法和事件的 happening 一致；有没有由 platform-abilities 决定 */
export const EVENTS = ['message', 'follow', 'join', 'time', 'request', 'menu', 'leave', 'added', 'unfollow'] as const;
export const COMMON_EVENTS = 4;
/** 分两条路时看什么 */
export const CHECKS = ['words', 'media', 'hours', 'people', 'place', 'role', 'tag', 'value'] as const;
export const MEDIA = ['image', 'audio', 'video', 'file'] as const;
export const PICKS = ['number', 'phone', 'email', 'link', 'after', 'regex'] as const;
export const VALUE_OPS = ['has', 'is', 'more', 'less', 'filled'] as const;
const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** 写在 {} 里用的名称 */
const NameSchema = z.string().trim().max(20).regex(/^[^{}]*$/);

/** 没填完也能保存，开启前由 findProblems 检查 */
const NodeDataSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('start'),
    event: z.enum(EVENTS),
    // 合成一条正则后不能超过引擎的长度上限
    words: WordsSchema.refine((words) => toMatch(words).pattern.length <= 1000),
    match: z.enum(MATCHES).optional(),
    where: z.enum(['all', 'private', 'group']),
    /** 只对这些人、这些群 */
    people: z.array(RecipientSchema).max(20).optional(),
    at: z.object({
      repeat: z.enum(REPEATS),
      time: TimeSchema,
      weekday: z.number().int().min(0).max(6),
      days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      day: z.number().int().min(1).max(31),
      date: DateSchema.optional(),
    }),
    timezone: text(100),
    to: RecipientSchema,
  }),
  // later：说的是晚点回他，记到“等你回复”里
  z.object({ kind: z.literal('reply'), texts: z.array(text(4000)).min(1).max(10), extras: DraftExtrasSchema.optional(), later: z.boolean().optional() }),
  // save：先不发，记下来后面用
  z.object({ kind: z.literal('ai'), prompt: text(8000), modelId: text(200), save: NameSchema.optional() }),
  // 依次问几项资料，记进客户资料；对方都答完了才走下一步
  z.object({ kind: z.literal('ask'), items: z.array(AskItemSchema).max(MAX_ASKS) }),
  z.object({
    kind: z.literal('check'),
    // 不写就是看说了什么
    by: z.enum(CHECKS).optional(),
    words: WordsSchema.refine((words) => toMatch(words).pattern.length <= 1000),
    match: z.enum(MATCHES).optional(),
    media: z.array(z.enum(MEDIA)).optional(),
    people: z.array(RecipientSchema).max(20).optional(),
    hours: z.object({ from: TimeSchema, to: TimeSchema, days: z.array(z.number().int().min(0).max(6)).max(7) }).optional(),
    tag: text(20).optional(),
    value: z.object({ name: NameSchema, op: z.enum(VALUE_OPS), to: text(200) }).optional(),
  }),
  z.object({ kind: z.literal('notify'), to: RecipientSchema, text: text(2000), /** 是“叫我来”，同时照常自动回复：也记到“等你回复”里 */ calls: z.boolean().optional() }),
  // 叫主人来回；to 不填就只在控制台里提醒
  z.object({ kind: z.literal('human'), to: RecipientSchema }),
  z.object({
    kind: z.literal('fetch'),
    url: text(2000),
    /** 不写时把对方的话按固定的格式发过去 */
    custom: z
      .object({
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        headers: z.array(z.object({ name: text(100), value: text(2000) })).max(10),
        body: text(8000),
        /** 只要返回内容里的这一项，例如 data.status */
        path: text(200),
        /** 同一次返回里再取几项，各自起名 */
        more: z.array(z.object({ path: text(200), name: NameSchema })).max(8).optional(),
      })
      .optional(),
    /** 访问失败时当作没有结果接着走；不写就停在这一步 */
    goesOn: z.boolean().optional(),
    save: NameSchema.optional(),
  }),
  // 从对方的话里取出一段，起个名称后面用
  z.object({ kind: z.literal('pick'), what: z.enum(PICKS), pattern: text(200), name: NameSchema }),
  z.object({ kind: z.literal('tag'), op: z.enum(['add', 'remove']), tag: text(20) }),
  z.object({ kind: z.literal('forward'), to: RecipientSchema }),
  z.object({ kind: z.literal('recall') }),
  // 禁言几分钟，或移出群；最长 30 天
  z.object({ kind: z.literal('moderate'), remove: z.boolean(), minutes: z.number().int().min(1).max(43_200) }),
  z.object({ kind: z.literal('approve'), accept: z.boolean(), reason: text(200) }),
  z.object({ kind: z.literal('wait'), seconds: z.number().int().min(1).max(30) }),
  // 过一段时间再走后面的；keeps：对方中间说过话也照样走
  z.object({ kind: z.literal('later'), amount: z.number().int().min(1).max(365), unit: z.enum(UNITS), keeps: z.boolean() }),
]);
export type NodeData = z.infer<typeof NodeDataSchema>;
export type StartData = Extract<NodeData, { kind: 'start' }>;
export type CheckData = Extract<NodeData, { kind: 'check' }>;
export type CheckBy = (typeof CHECKS)[number];
export type StepKind = Exclude<NodeData['kind'], 'start'>;
export type CanvasEvent = StartData['event'];
export type Out = 'out' | 'yes' | 'no';

const NodeSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  x: z.number().min(-1e6).max(1e6),
  y: z.number().min(-1e6).max(1e6),
  data: NodeDataSchema,
});
const LinkSchema = z.object({ from: z.string(), out: z.enum(['out', 'yes', 'no']), to: z.string() });
export type CanvasNode = z.infer<typeof NodeSchema>;
export type CanvasLink = z.infer<typeof LinkSchema>;

export const outsOf = (kind: NodeData['kind']): Out[] => (kind === 'check' ? ['yes', 'no'] : ['out']);
export const nextOf = (links: CanvasLink[], id: string, out: Out) => links.find((l) => l.from === id && l.out === out)?.to;

/** 从 id 往后能到的所有节点，包括它自己；without 当作不存在 */
export function reach(links: CanvasLink[], id: string | undefined, without?: string): Set<string> {
  const seen = new Set<string>();
  const queue = id === undefined ? [] : [id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (seen.has(at) || at === without) continue;
    seen.add(at);
    for (const l of links) if (l.from === at) queue.push(l.to);
  }
  return seen;
}

/** 连上以后不能绕回来 */
export const canLink = (links: CanvasLink[], from: string, to: string) => !reach(links, to).has(from);

export const GraphSchema = z
  .object({ nodes: z.array(NodeSchema).min(1).max(MAX_NODES), links: z.array(LinkSchema).max(MAX_NODES * 2) })
  .refine(({ nodes, links }) => {
    const byId = new Map(nodes.map((n) => [n.id, n.data.kind]));
    if (byId.size !== nodes.length || nodes.filter((n) => n.data.kind === 'start').length !== 1) return false;
    const used = new Set<string>();
    const checked: CanvasLink[] = [];
    return links.every((l) => {
      const from = byId.get(l.from);
      const to = byId.get(l.to);
      const key = `${l.from} ${l.out}`;
      if (!from || !to || to === 'start' || !outsOf(from).includes(l.out) || used.has(key) || !canLink(checked, l.from, l.to)) return false;
      used.add(key);
      checked.push(l);
      return true;
    });
  });
export type Graph = z.infer<typeof GraphSchema>;

export const startOf = ({ nodes }: Pick<Graph, 'nodes'>) =>
  nodes.find((n): n is CanvasNode & { data: StartData } => n.data.kind === 'start')!;

/** 两条分支最先汇合的地方：不管走哪边都一定会经过它 */
export function mergeOf(nodes: Pick<CanvasNode, 'id' | 'data'>[], links: CanvasLink[], id: string): string | undefined {
  const byId = new Map(nodes.map((n) => [n.id, n.data.kind]));
  const no = reach(links, nextOf(links, id, 'no'));
  return [...reach(links, nextOf(links, id, 'yes'))]
    .filter((m) => no.has(m) && [...reach(links, id, m)].every((n) => outsOf(byId.get(n)!).every((out) => nextOf(links, n, out))))
    .find((m, _i, all) => all.every((other) => reach(links, m).has(other)));
}

/** 回话、办事的步骤；只看了看、记了记的不算 */
const acts = (d: NodeData) => !['start', 'check', 'pick', 'wait', 'later'].includes(d.kind) && !(d.kind === 'ai' && d.save?.trim());

/** 走到这一步之前可能回过话、办过事 */
export const actsBefore = ({ nodes, links }: { nodes: Pick<CanvasNode, 'id' | 'data'>[]; links: CanvasLink[] }, id: string) =>
  nodes.some((n) => n.id !== id && acts(n.data) && reach(links, n.id).has(id));

const isAfterHours = (nodes: Pick<CanvasNode, 'id' | 'data'>[], into: CanvasLink[]) =>
  into.length > 0 &&
  into.every((l) => {
    const from = nodes.find((n) => n.id === l.from)?.data;
    return l.out === 'no' && from?.kind === 'check' && from.by === 'hours';
  });

/** 这句回复之后还要主人来回：勾了“晚点回他”；没动过这个开关时，只接在“不在营业时间”后面的就算 */
export const saysLater = ({ nodes, links }: { nodes: Pick<CanvasNode, 'id' | 'data'>[]; links: CanvasLink[] }, { id, data }: Pick<CanvasNode, 'id' | 'data'>) =>
  data.kind === 'reply' &&
  (data.later ?? isAfterHours(nodes, links.filter((l) => l.to === id)));

/** 有一条路走到这一步时还什么都没回。问资料的，要是都已经知道就一句也不问；asked 时把问资料也算作说过话 */
export const silentBefore = ({ nodes, links }: { nodes: Pick<CanvasNode, 'id' | 'data'>[]; links: CanvasLink[] }, id: string, asked = false) => {
  const seen = new Set<string>();
  const queue = nodes.filter((n) => n.data.kind === 'start').map((n) => n.id);
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (at === id) return true;
    const d = nodes.find((n) => n.id === at)?.data;
    if (seen.has(at) || !d || (acts(d) && (asked || d.kind !== 'ask'))) continue;
    seen.add(at);
    for (const l of links) if (l.from === at) queue.push(l.to);
  }
  return false;
};

/** 只是约好过一段时间再做什么，当时什么都不说不做：不占这条消息，谁来回答都照样约 */
export const onlyPlans = (graph: Graph) => {
  const start = startOf(graph);
  const seen = new Set<string>();
  const queue = [start.id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (seen.has(at)) continue;
    seen.add(at);
    const kind = graph.nodes.find((n) => n.id === at)!.data.kind;
    if (!['start', 'check', 'pick', 'later'].includes(kind)) return false;
    if (kind !== 'later') for (const l of graph.links) if (l.from === at) queue.push(l.to);
  }
  return start.data.event === 'message' && graph.nodes.some((n) => seen.has(n.id) && n.data.kind === 'later');
};

/** 有的分支后面没有步骤，或者还没回话就要过一段时间：走到那里就按平时的方式回答 */
export const passesOn = (graph: Graph) => {
  const start = startOf(graph);
  const used = reach(graph.links, start.id);
  return (
    start.data.event === 'message' &&
    graph.nodes.some((n) => used.has(n.id) && (n.data.kind === 'later' ? silentBefore(graph, n.id) : n.data.kind === 'check' && outsOf('check').some((out) => !nextOf(graph.links, n.id, out))))
  );
};

/** 处理所有消息，平时的回答轮不到 */
export const takesAll = (graph: Graph) => {
  const { event, words, where, people } = startOf(graph).data;
  return event === 'message' && words.length === 0 && where === 'all' && !people?.length && !passesOn(graph);
};

/** 简单的表单只会填说到哪些词、在哪里说 */
const isPlainStart = ({ event, match, people }: StartData) => event === 'message' && (match ?? 'contains') === 'contains' && !people?.length;

/** 只写了“{名字}：{原话}”，没有另外写内容 */
const isPlainNote = (note: string) => /^\{[^{}]+\}[：:] ?\{[^{}]+\}$/.test(note.trim());

/**
 * “说到这些词就叫我”：开头 → 先回一句 → 叫主人来，可以用简单的表单改。
 * stops：叫了主人以后机器人先停下；不停的那种只是把原话转给主人
 */
export function asHumanRule({ nodes, links }: Graph): { start: StartData; texts: string[]; extras?: ReplyExtras; to: Recipient; stops: boolean } | null {
  const start = startOf({ nodes });
  if (nodes.length !== 3 || links.length !== 2 || !isPlainStart(start.data)) return null;
  const reply = nodes.find((n) => n.id === nextOf(links, start.id, 'out'))?.data;
  const call = nodes.find((n) => n.data.kind === 'human' || (n.data.kind === 'notify' && isPlainNote(n.data.text)))?.data;
  if (reply?.kind !== 'reply' || (call?.kind !== 'human' && call?.kind !== 'notify')) return null;
  return { start: start.data, texts: reply.texts, extras: reply.extras, to: call.to, stops: call.kind === 'human' };
}

/** “说到这些词就问几项资料”：开头 → 问 → 回一句（→ 把结果发给谁），可以用简单的表单改 */
export function asAskRule({ nodes, links }: Graph): { start: StartData; items: AskItem[]; texts: string[]; extras?: ReplyExtras; to: Recipient | null } | null {
  const start = startOf({ nodes });
  if (!isPlainStart(start.data) || nodes.length < 3 || nodes.length > 4 || links.length !== nodes.length - 1) return null;
  const [ask, reply, call] = stepsOf({ nodes, links });
  if (ask?.kind !== 'ask' || reply?.kind !== 'reply') return null;
  if (nodes.length === 4 && !(call?.kind === 'notify' && isPlainNote(call.text))) return null;
  return { start: start.data, items: ask.items, texts: reply.texts, extras: reply.extras, to: call?.kind === 'notify' ? call.to : null };
}

/** 从开头往后依次执行的步骤，分支走“说到了”那边 */
export function stepsOf({ nodes, links }: Graph): NodeData[] {
  const byId = new Map(nodes.map((n) => [n.id, n.data]));
  const steps: NodeData[] = [];
  let at = nextOf(links, startOf({ nodes }).id, 'out');
  while (at !== undefined) {
    steps.push(byId.get(at)!);
    at = nextOf(links, at, 'out') ?? nextOf(links, at, 'yes') ?? nextOf(links, at, 'no');
  }
  return steps;
}

/** 平台做不到的不提供 */
export const eventsFor = (platform: string): CanvasEvent[] =>
  EVENTS.filter((event) => event === 'message' || (event === 'time' ? canPush(platform) : tells(platform, event)));

/** 对方发来的是一条私聊或群聊消息，可以接着问、叫人来回 */
const talks = (platform: string, event: CanvasEvent) => event === 'message' || (event === 'follow' && followsByMessage(platform));
/** 有对方写的字：说的话，或申请进群时写的理由 */
const writes = (event: CanvasEvent) => event === 'message' || event === 'request';
/** 只关系到一个人，不在群里 */
const isPersonal = (event: CanvasEvent) => ['message', 'follow', 'menu', 'unfollow'].includes(event);

/** 回复会发到哪里：已经走了的人收不到；QQ 不能私聊还没进群的人 */
export function repliesTo(platform: string, event: CanvasEvent): 'person' | 'group' | null {
  if (event === 'unfollow' || (event === 'request' && platform === 'qq')) return null;
  return ['join', 'leave', 'added'].includes(event) ? 'group' : 'person';
}

/** 最常用的放在前面，后面几种收在“更多”里 */
export function kindsFor(platform: string, event: CanvasEvent): StepKind[] {
  const can: Record<StepKind, boolean> = {
    reply: repliesTo(platform, event) !== null,
    ai: true,
    ask: talks(platform, event),
    approve: event === 'request',
    check: true,
    human: talks(platform, event),
    // 公众号要在 5 秒内回复
    wait: platform !== 'wechat_mp',
    later: canPush(platform) && talks(platform, event),
    notify: canPush(platform),
    fetch: true,
    pick: writes(event),
    tag: isPersonal(event),
    forward: event === 'message' && canForward(platform),
    recall: event === 'message' && canRecall(platform),
    moderate: event === 'message' && canModerate(platform),
  };
  return (Object.keys(can) as StepKind[]).filter((kind) => can[kind]);
}

export function checksFor(platform: string, event: CanvasEvent): CheckBy[] {
  const can: Record<CheckBy, boolean> = {
    words: writes(event),
    media: event === 'message' && sendsMedia(platform),
    hours: true,
    people: event !== 'time',
    place: event === 'message' && hasGroups(platform),
    role: event === 'message' && hasGroups(platform) && knowsRoles(platform),
    tag: isPersonal(event),
    value: true,
  };
  return CHECKS.filter((by) => can[by]);
}

/** 前面几步记下来、后面能用 {名称} 写进内容的 */
export const namesOf = (nodes: Pick<CanvasNode, 'data'>[]): string[] => [
  ...new Set(
    nodes
      .flatMap(({ data: d }) => {
        if (d.kind === 'pick') return [d.name];
        if (d.kind === 'fetch') return [d.save ?? '', ...(d.custom?.more ?? []).map((x) => x.name)];
        if (d.kind === 'ai') return [d.save ?? ''];
        return d.kind === 'ask' ? d.items.map((x) => x.label) : [];
      })
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

/** 不用前面记下就能写的 */
const TAGS = ['名字', 'name', '原话', 'message', '群名', 'group', '日期', 'date', '时间', 'time'];
const isTag = (tag: string, names: string[]) => TAGS.includes(tag.trim()) || names.includes(tag.trim());
/** 写了却认不出来的 {名称}，会原样发出去 */
export function strangeTags(d: NodeData, names: string[]): string[] {
  const texts =
    d.kind === 'reply' ? d.texts : d.kind === 'notify' ? [d.text] : d.kind === 'approve' ? [d.reason] : d.kind === 'fetch' ? [d.url, d.custom?.body ?? '', ...(d.custom?.headers ?? []).map((h) => h.value)] : [];
  return [...new Set(texts.flatMap((x) => [...x.matchAll(/\{([^{}$"'\n:]{1,20})\}/g)].map((m) => m[1])))].filter((x) => x.trim() && !isTag(x, names));
}
/** 看着像 JSON 的，换掉 {名称} 以后要读得出来 */
const isBody = (body: string, names: string[]) => {
  if (!/^\s*[{[]/.test(body)) return true;
  try {
    JSON.parse(body.replaceAll(/\{([^{}$]{1,40})\}/g, (whole, tag: string) => (isTag(tag, names) ? '0' : whole)));
    return true;
  } catch {
    return false;
  }
};

export type ProblemCode =
  | 'text' | 'model' | 'words' | 'to' | 'url' | 'button' | 'ask' | 'private' | 'step' | 'unsupported'
  | 'pattern' | 'media' | 'days' | 'people' | 'tag' | 'name' | 'value' | 'group' | 'body' | 'json' | 'number' | 'past';
export type Problem = { id: string; code: ProblemCode };

export const isWebUrl = (url: string) => /^https?:\/\//i.test(url.trim()) && URL.canParse(url.trim());

/** 自己写的规则能不能用；引擎不支持前后查找和引用前面的分组 */
const isPattern = (pattern: string) => {
  if (/\(\?<?[=!]|(?<!\\)(?:\\\\)*\\[1-9]/.test(pattern)) return false;
  try {
    return Boolean(new RegExp(pattern));
  } catch {
    return false;
  }
};
const needsPattern = ({ match, words }: { match?: string; words: string[] }) => match === 'regex' && words.length > 0 && !isPattern(words[0]);

/** “1,024”“99 元”都算数字 */
export const numberOf = (text: string): number | null => {
  const n = Number.parseFloat(text.trim().replaceAll(/[,，]/g, ''));
  return Number.isFinite(n) ? n : null;
};

function checkProblem(d: CheckData, graph: Graph, platform: string, event: CanvasEvent): ProblemCode | null {
  const by = d.by ?? 'words';
  if (!checksFor(platform, event).includes(by)) return 'unsupported';
  switch (by) {
    case 'words':
      return !d.words.length ? 'words' : needsPattern(d) ? 'pattern' : null;
    case 'media':
      return d.media?.length ? null : 'media';
    case 'hours':
      return d.hours?.days.length ? null : 'days';
    case 'people':
      return d.people?.length ? null : 'people';
    case 'tag':
      return d.tag?.trim() ? null : 'tag';
    case 'value':
      if (!d.value || !namesOf(graph.nodes).includes(d.value.name)) return 'value';
      if (d.value.op === 'more' || d.value.op === 'less') return numberOf(d.value.to) === null ? 'number' : null;
      return d.value.op === 'filled' || d.value.to.trim() ? null : 'value';
    default:
      return null;
  }
}

function problemOf(node: CanvasNode, graph: Graph, platform: string, event: CanvasEvent): ProblemCode | null {
  const d = node.data;
  if (d.kind === 'start') {
    if (!eventsFor(platform).includes(d.event) || (d.where !== 'all' && !hasGroups(platform))) return 'unsupported';
    if (d.event === 'time' && !d.to.id.trim()) return 'to';
    if (d.event === 'time' && isPast(d.at, d.timezone)) return 'past';
    if (d.event === 'message' && needsPattern(d)) return 'pattern';
    return nextOf(graph.links, node.id, 'out') ? null : 'step';
  }
  if (!kindsFor(platform, event).includes(d.kind)) return 'unsupported';
  switch (d.kind) {
    case 'reply':
      if (!d.texts.some((x) => x.trim()) && !d.extras?.image) return 'text';
      return cleanExtras(d.extras) ? null : 'button';
    case 'ai':
      // 没有人能收到时，写好的内容只能留给后面用
      return !d.modelId ? 'model' : repliesTo(platform, event) || d.save?.trim() ? null : 'name';
    case 'ask':
      if (!goodAsks(d.items)) return 'ask';
      return hasGroups(platform) && event === 'message' && startOf(graph).data.where !== 'private' ? 'private' : null;
    case 'later':
      if (hasGroups(platform) && event === 'message' && startOf(graph).data.where !== 'private') return 'private';
      return nextOf(graph.links, node.id, 'out') ? null : 'step';
    case 'check':
      return checkProblem(d, graph, platform, event);
    case 'notify':
      return !d.to.id.trim() ? 'to' : d.text.trim() ? null : 'text';
    case 'fetch':
      if (!isWebUrl(d.url)) return 'url';
      if (d.custom?.headers.some((h) => !/^[\w!#$%&'*+.^`|~-]+$/.test(h.name.trim()))) return 'body';
      if (d.custom && d.custom.method !== 'GET' && !isBody(d.custom.body, namesOf(graph.nodes))) return 'json';
      if (d.custom?.more?.some((x) => !x.name.trim() || !x.path.trim())) return 'name';
      return repliesTo(platform, event) || d.save?.trim() ? null : 'name';
    case 'pick':
      if (d.what === 'after' && !d.pattern.trim()) return 'words';
      if (d.what === 'regex' && !(d.pattern.trim() && isPattern(d.pattern))) return 'pattern';
      return d.name.trim() ? null : 'name';
    case 'tag':
      if (!d.tag.trim()) return 'tag';
      return startOf(graph).data.event === 'message' && startOf(graph).data.where === 'group' ? 'private' : null;
    case 'forward':
      return d.to.id.trim() ? null : 'to';
    case 'recall':
    case 'moderate':
      return startOf(graph).data.where === 'group' ? null : 'group';
    case 'approve':
    case 'wait':
    case 'human':
      return null;
  }
}

/** 开启前还缺什么；没有连上的节点不执行，也不检查 */
export function findProblems(graph: Graph, platform: string): Problem[] {
  const start = startOf(graph);
  const used = reach(graph.links, start.id);
  return graph.nodes.flatMap((n) => {
    const code = used.has(n.id) ? problemOf(n, graph, platform, start.data.event) : null;
    return code ? [{ id: n.id, code }] : [];
  });
}
