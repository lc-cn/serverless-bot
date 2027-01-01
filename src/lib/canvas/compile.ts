import { cleanExtras } from '@/lib/bots/reply-extras';
import { environments, escapeRegex, splitWords, toMatch } from '@/lib/bots/match-words';
import { followsByMessage } from '@/lib/bots/platform-abilities';
import type { Flow, Job, Step, Trigger } from '@/types';
import { PASS } from '@/core/flow/flow-run-policy';
import { namesOf, nextOf, numberOf, passesOn, reach, saysLater, startOf, type CanvasEvent, type CanvasNode, type CheckData, type Graph, type NodeData, type Recipient, type StartData } from './graph';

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
/** 对方写的字：说的话，或申请进群时写的理由 */
const TEXT = '(event.rawContent || event.comment || "")';
const SAID = `\${${TEXT}}`;

/** 写进表达式里的文字：$ 换成转义，免得 ${ 被当成变量 */
const literal = (value: unknown) => JSON.stringify(value).replaceAll('$', '\\u0024');

/** 前面几步记下来的内容按名称存成变量；还没走到那一步时是空的 */
export const varOf = (names: string[], name: string) => `val_${names.indexOf(name.trim())}`;
const valueOf = (names: string[], name: string) => {
  const x = varOf(names, name);
  return `(typeof ${x} === "undefined" ? "" : String(${x} ?? ""))`;
};

/** 日期和时间按开头选的时区算，表达式里有花括号，不能直接写在内容里 */
const CLOCK = [
  { tag: '日期', to: 'today_zh', call: 'toLocaleDateString("zh-CN"', options: '' },
  { tag: 'date', to: 'today_en', call: 'toLocaleDateString("en-US"', options: ', dateStyle: "medium"' },
  { tag: '时间', to: 'now_zh', call: 'toLocaleTimeString("en-GB"', options: ', hour: "2-digit", minute: "2-digit"' },
  { tag: 'time', to: 'now_en', call: 'toLocaleTimeString("en-GB"', options: ', hour: "2-digit", minute: "2-digit"' },
];

const TAG = /\{([^{}$]{1,40})\}/g;
/** 页面上写的 {名字}、{原话} 和前面记下的 {名称}，换成表达式；认不出来的照原样留着 */
function exprOf(tag: string, names: string[]): string | null {
  const name = tag.trim();
  // 问的资料也可能叫“名字”，还没答时用平台上的名字
  if (name === '名字' || name === '称呼' || name === 'name') return `(${names.includes(name) ? `${valueOf(names, name)} || ` : ''}event.sender.nickname || "")`;
  if (names.includes(name)) return valueOf(names, name);
  if (name === '原话' || name === 'message') return TEXT;
  if (name === '群名' || name === 'group') return '(event.groupName || "")';
  return CLOCK.find((x) => x.tag === name)?.to ?? null;
}
/** wrap：写进网址或 JSON 里时怎么转义 */
const fillWith = (text: string, names: string[], wrap: (expr: string) => string = (x) => x) =>
  text.replaceAll(TAG, (whole, tag: string) => {
    const expr = exprOf(tag, names);
    return expr ? `\${${wrap(expr)}}` : whole;
  });
/** 单独的 . 和 .. 在网址里是换目录，不能照写 */
const inUrl = (expr: string) => `[".", ".."].includes(String(${expr})) ? "" : encodeURIComponent(${expr})`;
const inJson = (expr: string) => `JSON.stringify(String(${expr})).slice(1, -1)`;

/** 发给别人看时写上是哪个群说的 */
const WHO = `${NAME}\${event.groupName ? " (" + event.groupName + ")" : ""}`;
const fillNote = (text: string, names: string[]) => fillWith(names.includes('名字') || names.includes('name') || /\{(群名|group)\}/.test(text) ? text : text.replaceAll(/\{(名字|name)\}/g, () => WHO), names);

/** 没有人说话时，告诉 AI 发生了什么 */
const ASK: Record<CanvasEvent, string> = {
  message: SAID,
  follow: `${NAME} just opened this chat for the first time. Follow the instructions above and write what to say.`,
  join: `${NAME} just joined the group. Follow the instructions above and write what to say.`,
  leave: `${NAME} just left the group. Follow the instructions above and write what to say.`,
  request: `${NAME} asks to join the group\${event.groupName ? " " + event.groupName : ""}. They wrote: ${SAID}\nFollow the instructions above.`,
  menu: `${NAME} tapped the menu item "\${event.extra?.event_key || ""}". Follow the instructions above and write what to say.`,
  added: 'You were just added to this group. Follow the instructions above and write what to say.',
  unfollow: `${NAME} just unfollowed. Follow the instructions above.`,
  time: 'Follow the instructions above and write the message to send now.',
};

const ASK_LATER = `Some time has passed since they last wrote: "${SAID}". Follow the instructions above and write the message to send them now.`;

/** 问完资料接着往下走时，把问之前记下的和刚问到的都带上 */
export function carry(graph: Graph, values: Record<string, string> = {}, got: { label: string; value: string }[]): Record<string, string> {
  const names = namesOf(graph.nodes);
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = got.find((x) => x.label.trim() === name)?.value ?? values[name];
      return value === undefined ? [] : [[varOf(names, name), value]];
    }),
  );
}

type Draft = Pick<Step, 'type' | 'config'>;
type CompileOptions = {
  quick?: boolean;
  canvasId?: string;
  /** 从这一步的后面开始：客人答完资料以后接着走 */
  after?: string;
  /** 过了一段时间才走到这里 */
  later?: boolean;
  /** 试一试时假装这几个判断的结果 */
  pretend?: Record<string, boolean>;
};
type Context = CompileOptions & { start: StartData; names: string[] };

/** 有内容才发 */
const sendVariable = (name: string): Draft[] => [
  { type: 'conditional', config: { condition: `String(${name} ?? "").trim() !== ""`, skipNext: 1 } },
  { type: 'send_message', config: { content: `\${String(${name}).slice(0, 4000)}` } },
];
/** 记下来给后面用，或者直接发给对方 */
const keepOrSend = (from: string, save: string | undefined, names: string[]): Draft[] =>
  save?.trim() ? [{ type: 'set_variable', config: { name: varOf(names, save), expression: `String(${from} ?? "")` } }] : sendVariable(from);

const PATTERNS = {
  number: String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`,
  phone: String.raw`(?:\+?\d{1,3}[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}|\+?\d[\d\s-]{6,16}\d`,
  email: String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
  link: String.raw`https?://[^\s，。）)]+`,
};
/** 从对方写的字里取出一段；没有就是空的 */
function pickFrom({ what, pattern }: Extract<NodeData, { kind: 'pick' }>): string {
  if (what === 'regex') {
    const found = `${TEXT}.match(${literal(`(?i)${pattern}`)})`;
    // 写了括号就取括号里的
    return `(${found}?.[1] ?? ${found}?.[0] ?? "")`;
  }
  const rule = what === 'after' ? String.raw`${escapeRegex(pattern.trim())}[\s:：,，是为]*([^\s,，。.!！?？]+)` : PATTERNS[what];
  return `(${TEXT}.match(${literal(`(?i)${rule}`)})?.[${what === 'after' ? 1 : 0}] ?? "").trim()`;
}

function fetchStep(d: Extract<NodeData, { kind: 'fetch' }>, saved: string, names: string[]): Draft[] {
  const url = fillWith(d.url.trim(), names, inUrl);
  const base = { url, saveAs: saved, timeoutMs: 15_000, maxBytes: 256 * 1024, ...(d.custom && d.custom.method !== 'GET' ? { once: true } : {}), ...(d.goesOn ? { optional: true } : {}) };
  if (!d.custom) {
    const value = (expr: string) => `\${JSON.stringify(${expr} || "")}`;
    const body = `{"text":${value(TEXT)},"name":${value('event.sender.nickname')},"userId":${value('event.sender.userId')},"groupId":${value('event.groupId')}}`;
    return [{ type: 'call_api', config: { ...base, method: 'POST', body, responseKind: 'text' } }, ...keepOrSend(saved, d.save, names)];
  }
  const { method, headers, body, path, more = [] } = d.custom;
  /** 取返回内容里的一项；整个对象写成文字 */
  const partOf = (at: string) => {
    const part = `${saved}${at.trim().split(/[.[\]]+/).filter(Boolean).map((key) => `?.[${literal(key)}]`).join('')}`;
    return `(typeof ${part} === "object" && ${part} ? JSON.stringify(${part}) : (${part} ?? ""))`;
  };
  const picks = Boolean(path.trim()) || more.length > 0;
  const isJson = /^\s*[{[]/.test(body);
  return [
    {
      type: 'call_api',
      config: {
        ...base,
        method,
        headers: Object.fromEntries(headers.filter((h) => h.name.trim()).map((h) => [h.name.trim(), fillWith(h.value.trim(), names)])),
        ...(method !== 'GET' && body.trim() ? { body: fillWith(body, names, isJson ? inJson : undefined) } : {}),
        responseKind: picks ? 'auto' : 'text',
      },
    },
    ...more.map((x): Draft => ({ type: 'set_variable', config: { name: varOf(names, x.name), expression: `String(${partOf(x.path)})` } })),
    ...(picks ? [{ type: 'set_variable', config: { name: saved, expression: partOf(path) } } as Draft] : []),
    ...keepOrSend(saved, d.save, names),
  ];
}

function stepsOf({ id, data: d }: CanvasNode, index: number, { quick, later, canvasId = '', start, names }: Context): (Draft & { goto?: null })[] {
  const saved = `canvas_${index}`;
  const { event } = start;
  const fill = (text: string) => fillWith(text, names);
  const target = (to: Recipient) => ({ type: to.type, id: to.id.trim() });
  /** 对方发来消息时，被通知的人引用这条就能回给他 */
  const aboutSender = event === 'message' ? { aboutSender: true } : {};
  switch (d.kind) {
    case 'reply': {
      const texts = d.texts.map((x) => fill(x.trim())).filter(Boolean);
      const extras = { ...cleanExtras(d.extras), ...(d.later && event === 'message' ? { later: true } : {}) };
      return texts.length > 1
        ? [{ type: 'random_reply', config: { messageType: 'text', replies: texts, ...extras } }]
        : [{ type: 'send_message', config: { messageType: 'text', content: texts[0] ?? '', ...extras } }];
    }
    case 'ai':
      return [
        {
          type: 'llm_agent',
          config: { modelId: d.modelId, systemPrompt: fill(d.prompt), userPrompt: later ? ASK_LATER : ASK[event], saveAs: saved, ...(event === 'message' && !later && !d.save?.trim() ? { askOwner: true } : {}) },
        },
        ...keepOrSend(saved, d.save, names),
      ];
    case 'ask':
      return [
        {
          type: 'ask_customer',
          config: {
            canvasId,
            node: id,
            items: d.items.map((x) => ({ ...x, label: x.label.trim(), question: x.question.trim() })),
            saveAs: saved,
            ...(start.words.length ? { onWords: true } : {}),
            values: Object.fromEntries(names.map((name) => [name, varOf(names, name)])),
          },
        },
        // 问了就先停在这里，等对方回答
        { type: 'conditional', config: { condition: `${saved} === true` }, goto: null },
      ];
    case 'notify':
      return [{ type: 'send_message', config: { content: fillNote(d.text, names), target: target(d.to), ...aboutSender, ...(d.calls && event === 'message' ? { calls: true } : {}) } }];
    case 'human':
      return [
        {
          type: 'ask_human',
          config: d.to.id.trim() ? { content: `🔔 ${WHO}: ${SAID}`, target: target(d.to), aboutSender: true } : {},
        },
      ];
    case 'fetch':
      return fetchStep(d, saved, names);
    case 'pick':
      return [{ type: 'set_variable', config: { name: varOf(names, d.name), expression: pickFrom(d) } }];
    case 'tag':
      return [{ type: 'customer_tag', config: { op: d.op, tag: d.tag.trim() } }];
    case 'forward':
      return [{ type: 'forward_message', config: { targetType: d.to.type, targetId: d.to.id.trim() } }];
    case 'recall':
      return [{ type: 'recall_message', config: { strict: true } }];
    case 'moderate':
      return [{ type: 'moderate_member', config: { remove: d.remove, minutes: d.minutes } }];
    case 'approve':
      return [{ type: 'handle_request', config: { approve: d.accept, reason: d.accept ? undefined : fill(d.reason.trim()) || undefined, strict: true } }];
    case 'later':
      // 试一试时马上接着走
      return quick
        ? [{ type: 'delay', config: { seconds: 0 } }]
        : [{ type: 'follow_up', config: { canvasId, node: id, amount: d.amount, unit: d.unit, keeps: d.keeps, timeZone: start.timezone, values: Object.fromEntries(names.map((name) => [name, varOf(names, name)])) } }];
    case 'wait':
      return [{ type: 'delay', config: { seconds: quick ? 0 : d.seconds } }];
    default:
      return [];
  }
}

const CHECK_TEXT = {
  contains: (words: string) => `${words}.some(w => String(${TEXT}).toLowerCase().includes(w))`,
  exact: (words: string) => `${words}.includes(String(${TEXT}).trim().toLowerCase())`,
  prefix: (words: string) => `${words}.some(w => String(${TEXT}).trim().toLowerCase().startsWith(w))`,
};

/** 写了几个就是说到哪个都算；“1,024”是一个数 */
const eitherOf = (to: string): string[] => {
  const one = to.trim();
  const list = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(one) ? [one] : splitWords(one);
  return list.length ? list : [one];
};

/** 走“是”那边的条件；有的要先查一下 */
function conditionOf(d: CheckData, index: number, { start, names }: Context, platform: string): { before: Draft[]; condition: string } {
  const by = d.by ?? 'words';
  const only = (condition: string) => ({ before: [], condition });
  const saved = `canvas_${index}`;
  switch (by) {
    case 'words':
      return only(
        d.match === 'regex'
          ? `Boolean(String(${TEXT}).match(${literal(`(?i)${d.words[0] ?? ''}`)}))`
          : CHECK_TEXT[d.match ?? 'contains'](literal(d.words.map((w) => w.toLowerCase()))),
      );
    case 'media':
      return only(`(event.content || []).some(s => ${literal(d.media ?? [])}.includes(s.type))`);
    case 'people': {
      const ids = (type: Recipient['type']) => literal((d.people ?? []).filter((p) => p.type === type).map((p) => p.id.trim()));
      return only(`${ids('private')}.includes(String(event.sender.userId)) || ${ids('group')}.includes(String(event.groupId || ""))`);
    }
    case 'place':
      return only('Boolean(event.groupId)');
    case 'role':
      // Telegram 的消息里不写谁是管理员，要另外查；别的平台写了
      return platform === 'telegram'
        ? { before: [{ type: 'get_user_info', config: { groupId: '${event.groupId || ""}', saveAs: saved } }], condition: `["admin", "owner"].includes(event.sender.role) || ["admin", "owner"].includes(${saved}?.role)` }
        : only('["admin", "owner"].includes(event.sender.role)');
    case 'hours': {
      const { from, to, days } = d.hours ?? { from: '09:00', to: '18:00', days: [] };
      const zone = `timeZone: ${literal(start.timezone)}`;
      const now = `new Date().toLocaleTimeString("en-GB", { ${zone}, hour: "2-digit", minute: "2-digit" })`;
      const day = `["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Date().toLocaleDateString("en-US", { ${zone}, weekday: "short" }))`;
      // 跨过半夜的时段分成两截
      if (from < to) return only(`${literal(days)}.includes(${day}) && ${now} >= "${from}" && ${now} < "${to}"`);
      // 半夜以后算前一天的
      const after = days.map((x) => (x + 1) % 7);
      return only(`(${literal(days)}.includes(${day}) && ${now} >= "${from}") || (${literal(after)}.includes(${day}) && ${now} < "${to}")`);
    }
    case 'tag':
      return { before: [{ type: 'customer_tag', config: { op: 'has', tag: d.tag?.trim() ?? '', saveAs: saved } }], condition: `${saved} === true` };
    case 'value': {
      const { name, op, to } = d.value ?? { name: '', op: 'filled' as const, to: '' };
      const value = `${valueOf(names, name)}.trim()`;
      const wants = literal(eitherOf(to).map((w) => w.toLowerCase()));
      // “99 元”“1,024”也能比大小
      const number = `parseFloat(${value}.replaceAll(",", ""))`;
      const limit = String(numberOf(to) ?? 0);
      const conditions = {
        filled: `${value} !== ""`,
        has: `${wants}.some(w => ${value}.toLowerCase().includes(w))`,
        is: `${wants}.includes(${value}.toLowerCase())`,
        more: `${number} > ${limit}`,
        less: `${number} < ${limit}`,
      };
      return only(conditions[op]);
    }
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
export function compileSteps(graph: Graph, platform: string, options: CompileOptions = {}): Step[] {
  const start = startOf(graph);
  const context: Context = { ...options, start: start.data, names: namesOf(graph.nodes) };
  const first = options.after === undefined ? start.id : nextOf(graph.links, options.after, 'out');
  if (!first) return [];
  const order = inOrder(graph, first);
  // 走哪条路要到运行时才知道：到了“过一段时间”还什么都没回的，要留给平时的回答
  const passes = passesOn(graph);
  type Item = Draft & { node: string; goto?: string | null };
  const items: Item[] = [];
  const written = JSON.stringify(graph.nodes);
  for (const { tag, to, call, options } of CLOCK) {
    if (!new RegExp(`\\{\\s*${tag}\\s*\\}`).test(written)) continue;
    items.push({ node: '', type: 'set_variable', config: { name: to, expression: `new Date().${call}, { timeZone: ${literal(start.data.timezone)}${options} })` } });
  }
  const begins = new Map<string, number>();
  order.forEach((node, i) => {
    begins.set(node.id, items.length);
    const following = order[i + 1]?.id ?? (passes ? PASS : undefined);
    const { data } = node;
    if (data.kind === 'check') {
      const pretend = options.pretend?.[node.id];
      const { before, condition } = pretend === undefined ? conditionOf(data, i, context, platform) : { before: [], condition: String(pretend) };
      for (const step of before) items.push({ node: node.id, ...step });
      const [yes, no] = (['yes', 'no'] as const).map((out) => nextOf(graph.links, node.id, out) ?? (passes ? PASS : null));
      items.push({ node: node.id, type: 'conditional', config: { condition }, goto: no });
      if (yes !== following) items.push({ node: '', type: 'conditional', config: { condition: 'false' }, goto: yes });
      return;
    }
    const said = data.kind === 'reply' ? { ...node, data: { ...data, later: options.later ? data.later : saysLater(graph, node) } } : node;
    for (const step of stepsOf(said, i, context)) items.push({ node: node.id, ...step });
    const next = data.kind === 'later' && !options.quick ? (passes ? PASS : null) : (nextOf(graph.links, node.id, 'out') ?? null);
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

export function compileJob(canvas: CompilableCanvas, platform: string, options?: CompileOptions): Job {
  const { id, name, ownerId, createdAt, updatedAt } = canvas;
  return { id: `canvas_job_${id}`, name, enabled: true, ownerId, createdAt, updatedAt, steps: compileSteps(canvas.graph, platform, { ...options, canvasId: id }) };
}

/** 只对选中的人和群 */
const onlyFor = (people: Recipient[] = []) => {
  const ids = (type: Recipient['type']) => people.filter((p) => p.type === type).map((p) => p.id.trim());
  return { allowUsers: ids('private'), allowGroups: ids('group') };
};

/** 有事发生时运行的流程；到点运行的由定时检查处理，返回 null。platform 是这个机器人的平台 */
export function compileCanvas(canvas: CompilableCanvas, platform: string): { trigger: Trigger; job: Job; flow: Flow } | null {
  const { id, name, ownerId, createdAt, updatedAt, enabled } = canvas;
  const { event, words, match, where, people } = startOf(canvas.graph).data;
  if (event === 'time') return null;
  const base = { name, ownerId, createdAt, updatedAt, enabled };
  const onMessage = event === 'message';
  const only = onlyFor(people);
  // 只选了群时，私聊里不用管
  const places = !onMessage ? (['private', 'group'] as const) : only.allowGroups.length && !only.allowUsers.length ? (['group'] as const) : environments(where);
  const trigger: Trigger = {
    ...base,
    id: `canvas_trigger_${id}`,
    eventType: event === 'request' ? 'request' : onMessage || (event === 'follow' && followsByMessage(platform)) ? 'message' : 'notice',
    match: toMatch(onMessage ? words : [], match),
    permission: { allowRoles: ['normal', 'admin', 'owner'], allowEnvironments: [...places], ...only },
    scope: {
      adapter: { allowBotIds: [canvas.botId] },
      ...(onMessage ? {} : { event: event === 'request' ? { allowSubTypes: ['group_join'] } : { allowHappenings: [event], ...(event === 'menu' && words.length ? { allowKeys: words } : {}) } }),
    },
  };
  const job = compileJob(canvas, platform);
  const flow: Flow = {
    ...base,
    id,
    eventType: trigger.eventType,
    priority: words.length > 0 || !onMessage ? PRIORITY.words : where === 'all' && !people?.length ? PRIORITY.all : PRIORITY.some,
    triggerIds: [trigger.id],
    targetKind: 'job',
    llmAgentId: null,
    jobIds: [job.id],
    haltLowerPriorityAfterMatch: trigger.eventType === 'message',
  };
  return { trigger, job, flow };
}

/** 执行过的步骤对应画布上的哪些节点 */
export function pathOf(steps: { stepId: string }[]): string[] {
  return [...new Set(steps.map((s) => s.stepId.split(':')[0]).filter((id) => id !== 'goto' && id !== PASS))];
}
