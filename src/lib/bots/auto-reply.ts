import { isEarly } from '@/lib/bots/reply-order';
import { z } from 'zod';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import type { Bot } from '@/core/bot';
import { getLlmAdapter } from '@/llm/registry';
import { storage } from '@/lib/persistence';
import { generateId } from '@/lib/shared/utils';
import { cleanExtras, ReplyExtrasSchema, type ReplyExtras } from './reply-extras';
import { environments, toMatch, toWords } from './match-words';
import { apiMessage } from '@/lib/i18n/api-message';
import type { BotConfig, BotEvent, Flow, FlowEventType, Job, LlmAgent, MatchRule, MessageEvent, Step, StepType, Trigger } from '@/types';

const required = (max: number) => z.string().trim().min(1).max(max);

export const ModelConnectionSchema = z.object({
  vendorKind: required(100),
  vendorName: required(100),
  apiBaseUrl: z.url({ protocol: /^https?$/ }).max(500),
  apiKey: required(1000),
  model: required(200),
});
export type ModelConnection = z.infer<typeof ModelConnectionSchema>;

/** 说到其中任何一个就算；空数组表示所有消息。合成一条正则后不能超过引擎的长度上限 */
const WordsSchema = z
  .array(required(200))
  .max(20)
  .transform((words) => [...new Set(words)])
  .refine((words) => toMatch(words).pattern.length <= 1000);
/** 多于一句时每次随机发一句 */
const TextsSchema = z.array(z.string().trim().max(4000)).min(1).max(10);
/** 带图片时可以不写字 */
const isFilled = ({ texts, extras }: { texts: string[]; extras?: ReplyExtras }) => texts.every(Boolean) || (texts.length === 1 && Boolean(extras?.image));
const WhereSchema = z.enum(['all', 'private', 'group']);
export type ReplyWhere = z.infer<typeof WhereSchema>;

export const AutoReplySchema = z.object({
  words: WordsSchema.default([]),
  where: WhereSchema.default('all'),
  /** 换回复方式时填原来那条的 id：新的建好后删掉它，并沿用它的开关 */
  replaces: required(200).optional(),
  reply: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), texts: TextsSchema, extras: ReplyExtrasSchema.optional() }).refine(isFilled),
    z.object({
      kind: z.literal('ai'),
      prompt: z.string().trim().max(8000).default(''),
      /** 已经添加过的模型；不填时用 connection 新建 */
      modelId: z.string().trim().max(200).optional(),
      connection: ModelConnectionSchema.optional(),
    }),
  ]),
});

export const AutoReplyUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  words: WordsSchema.optional(),
  where: WhereSchema.optional(),
  texts: TextsSchema.optional(),
  /** 和 texts 一起改；不填就是都不带 */
  extras: ReplyExtrasSchema.optional(),
  prompt: z.string().trim().max(8000).optional(),
  modelId: required(200).optional(),
  /** 换成新添加的模型 */
  connection: ModelConnectionSchema.optional(),
}).refine(({ texts, extras }) => (texts ? isFilled({ texts, extras }) : !extras));

export type AutoReplyInput = z.infer<typeof AutoReplySchema>;
export type AutoReplyUpdate = z.infer<typeof AutoReplyUpdateSchema>;
type AiReply = Extract<AutoReplyInput['reply'], { kind: 'ai' }>;

/** 机器人页面上的一条自动回复。结构复杂、不能在那里直接改的只有 advanced */
export type AutoReply = { id: string; name: string; enabled: boolean; /** 没排过先后时，在不挑内容的那些前面 */ early: boolean } & (
  | { kind: 'text'; words: string[]; where: ReplyWhere; texts: string[]; extras: ReplyExtras }
  | {
      kind: 'ai';
      words: string[];
      where: ReplyWhere;
      prompt: string;
      modelId: string | null;
      agentId: string;
      shared: boolean;
    }
  | {
      kind: 'advanced';
      /** 全局流程由管理员维护，不能在这里开关 */
      own: boolean;
      eventType: FlowEventType;
      conditions: Pick<MatchRule, 'type' | 'pattern'>[];
      /** 交给哪个 Agent；没有时按 steps 执行 */
      agentName: string | null;
      steps: StepType[];
      /** 同一个人的其他机器人也在用 */
      elsewhere: boolean;
    }
);

/** 数字小的先运行。控制台新建流程默认是 100，回复所有消息的要排在它们后面，否则会把它们全部拦下；只管私聊或群的排在全都管的前面 */
const PRIORITY = { keyword: 50, some: 900, all: 1000 };

const toWhere = (list: ('private' | 'group')[]): ReplyWhere => (list.length > 1 ? 'all' : list[0]);

/** 发送固定内容的步骤 */
function toStep(name: string, texts: string[], extras: ReplyExtras = {}): Step {
  const base = { id: `step_${generateId()}`, name, order: 0 };
  return texts.length === 1
    ? { ...base, type: 'send_message', config: { messageType: 'text', content: texts[0], ...extras } }
    : { ...base, type: 'random_reply', config: { messageType: 'text', replies: texts, ...extras } };
}

/** toStep 的反向；带有其他设置的步骤返回 null */
export function toTexts({ type, config }: Step): string[] | null {
  const only = (key: string) =>
    Object.keys(config).every((k) => k === key || k === 'image' || k === 'buttons' || (k === 'messageType' && config.messageType === 'text'));
  if (type === 'send_message' && typeof config.content === 'string' && only('content')) return [config.content];
  const { replies } = config;
  if (type === 'random_reply' && Array.isArray(replies) && replies.length > 0 && only('replies')) {
    return replies.every((x) => typeof x === 'string') ? replies : null;
  }
  return null;
}

/** 步骤里带的图片和按钮；不是在机器人页面填的返回 null */
const toExtras = ({ config }: Step) => cleanExtras(config as ReplyExtras);

/** 回复所有消息的流程，以及它管私聊、群还是都管 */
type CatchAll = { flow: Flow; where: ReplyWhere };

/** 已经在回复这个机器人所有消息的流程，按运行顺序排列 */
export async function findCatchAllFlows(bot: BotConfig, flows: Flow[]): Promise<CatchAll[]> {
  const triggers = await storage.listTriggersForUser(bot.ownerId!, 'message');
  const event = { type: 'message', platform: bot.platform, botId: bot.id } as MessageEvent;
  const catchAll = new Map(
    triggers
      .filter(
        ({ enabled, match, permission: p, scope }) =>
          enabled &&
          match.type === 'always' &&
          p.allowRoles.includes('normal') &&
          p.allowEnvironments.length > 0 &&
          !p.allowUsers?.length &&
          !p.allowGroups?.length &&
          !scope?.event?.allowSubTypes?.length &&
          TriggerScopeChecker.passes(event, bot as unknown as Bot, scope),
      )
      .map((t) => [t.id, t.permission.allowEnvironments]),
  );
  return flows
    .filter((f) => f.enabled)
    .map((flow) => ({ flow, on: new Set(flow.triggerIds.flatMap((id) => catchAll.get(id) ?? [])) }))
    .filter(({ on }) => on.size > 0)
    .map(({ flow, on }) => ({ flow, where: toWhere([...on]) }))
    .sort((a, b) => a.flow.priority - b.flow.priority);
}

/** 范围小的不能排在会拦下后续流程的“回复所有消息”后面；优先级相同时新建的先运行 */
export function pickPriority(
  { words, where }: { words: string[]; where: ReplyWhere },
  flows: Flow[],
  catchAll: CatchAll[],
  createdAt = Infinity,
): number {
  if (words.length === 0 && where === 'all') return Math.max(PRIORITY.all, ...flows.map((f) => f.priority + 1));
  const ahead = catchAll.filter((c) => c.flow.haltLowerPriorityAfterMatch && (words.length > 0 || c.where === 'all'));
  return Math.min(
    words.length > 0 ? PRIORITY.keyword : PRIORITY.some,
    ...ahead.map(({ flow: f }) => (f.createdAt < createdAt ? f.priority : f.priority - 1)),
  );
}

/** 用一句话试一下模型，地址、密钥或模型名不对时抛出模型服务返回的原因 */
export async function tryModel(connection: ModelConnection): Promise<void> {
  const { content } = await getLlmAdapter(connection.vendorKind).chat({
    apiKey: connection.apiKey,
    baseUrl: connection.apiBaseUrl,
    model: connection.model,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    timeoutMs: 30_000,
  });
  if (!content.trim()) throw new Error('empty reply');
}

/** 保存厂商和模型，返回模型 id。每建一项就登记撤销方法 */
export async function createModel(
  userId: string,
  c: ModelConnection,
  undo: (() => Promise<unknown>)[],
): Promise<string> {
  const profile = await storage.saveLlmVendorProfile(userId, {
    vendorKind: c.vendorKind,
    name: c.vendorName,
    apiBaseUrl: c.apiBaseUrl,
    apiKey: c.apiKey,
  });
  undo.push(() => storage.deleteLlmVendorProfile(profile.id, userId));
  const model = await storage.saveLlmVendorModel(userId, { profileId: profile.id, modelId: c.model });
  undo.push(() => storage.deleteLlmVendorModel(model.id, userId));
  return model.id;
}

/** 建立 AI 角色，返回 Agent id。每建一项就登记撤销方法 */
export async function createAgent(
  userId: string,
  reply: AiReply,
  name: string,
  undo: (() => Promise<unknown>)[],
): Promise<string> {
  const modelId = reply.modelId ?? (await createModel(userId, reply.connection!, undo));
  const agent = await storage.saveLlmAgent(userId, {
    name,
    configuredModelId: modelId,
    presetSystemPrompt: reply.prompt || undefined,
    extraJson: null,
    skillIds: [],
    toolIds: [],
    mcpServerIds: [],
  });
  undo.push(() => storage.deleteLlmAgent(agent.id, userId));
  return agent.id;
}

/** 只对这个机器人生效的触发器、步骤和流程 */
export function buildRecords(input: {
  bot: BotConfig;
  userId: string;
  name: string;
  words: string[];
  where?: ReplyWhere;
  texts: string[] | null;
  extras?: ReplyExtras;
  agentId: string | null;
  priority: number;
  enabled?: boolean;
}) {
  const now = Date.now();
  const base = { name: input.name, enabled: true, ownerId: input.userId, createdAt: now, updatedAt: now };
  const trigger: Trigger = {
    ...base,
    id: `trigger_${generateId()}`,
    eventType: 'message',
    match: toMatch(input.words),
    permission: { allowRoles: ['normal', 'admin', 'owner'], allowEnvironments: environments(input.where ?? 'all') },
    scope: { adapter: { allowBotIds: [input.bot.id] } },
  };
  const job: Job | null = input.texts && { ...base, id: `job_${generateId()}`, steps: [toStep(input.name, input.texts, input.extras)] };
  const flow: Flow = {
    ...base,
    enabled: input.enabled ?? true,
    id: generateId(),
    eventType: 'message',
    priority: input.priority,
    triggerIds: [trigger.id],
    targetKind: input.agentId ? 'agent' : 'job',
    llmAgentId: input.agentId,
    jobIds: job ? [job.id] : [],
    haltLowerPriorityAfterMatch: true,
  };
  return { trigger, job, flow };
}

/** 名称带上机器人和关键词；数据库里名称最长 255 个字符 */
export async function autoReplyName(bot: BotConfig, words: string[]): Promise<string> {
  const keyword = words.join('、');
  const name = await apiMessage(keyword ? 'quickStart.keywordName' : 'quickStart.allName', { bot: bot.name, keyword });
  return Array.from(name).slice(0, 200).join('');
}

type Parts = {
  flow: Flow;
  trigger: Trigger;
  words: string[];
  where: ReplyWhere;
} & ({ job: Job; texts: string[]; extras: ReplyExtras; agent: null } | { job: null; texts: null; extras: null; agent: LlmAgent });

/** 机器人页面能原样存回去：太多、太长或首尾有空格的不行 */
const fits = (schema: z.ZodType<string[]>, list: string[]) =>
  JSON.stringify(schema.safeParse(list).data) === JSON.stringify(list);

/** 只用于这个机器人、由一个触发器加固定内容或一个 Agent 组成的流程，可以在机器人页面直接改 */
function simpleParts(
  bot: BotConfig,
  flow: Flow,
  all: { flows: Flow[]; triggers: Trigger[]; jobs: Job[]; agents: LlmAgent[]; scheduledJobIds: Set<string> },
): Parts | null {
  if (flow.ownerId !== bot.ownerId || flow.triggerIds.length !== 1) return null;
  const others = all.flows.filter((f) => f.id !== flow.id);
  const trigger = all.triggers.find((t) => t.id === flow.triggerIds[0]);
  if (!trigger || trigger.ownerId !== bot.ownerId || others.some((f) => f.triggerIds.includes(trigger.id))) return null;
  const words = toWords(trigger.match);
  if (!trigger.enabled || !words || !fits(WordsSchema, words)) return null;

  const { adapter, event } = trigger.scope ?? {};
  const onlyThisBot =
    adapter?.allowBotIds?.length === 1 &&
    adapter.allowBotIds[0] === bot.id &&
    !adapter.allowPlatforms?.length &&
    !adapter.denyPlatforms?.length &&
    !adapter.denyBotIds?.length;
  const p = trigger.permission;
  const limited =
    event?.allowSubTypes?.length || event?.denySubTypes?.length ||
    p.allowUsers?.length || p.denyUsers?.length || p.allowGroups?.length || p.denyGroups?.length ||
    p.allowRoles.length < 3 || p.allowEnvironments.length === 0;
  if (!onlyThisBot || limited) return null;
  const base = { flow, trigger, words, where: toWhere(p.allowEnvironments) } as const;

  if (flow.targetKind === 'agent') {
    const agent = all.agents.find((a) => a.id === flow.llmAgentId);
    return agent ? { ...base, job: null, texts: null, extras: null, agent } : null;
  }
  if (flow.jobIds.length !== 1) return null;
  const job = all.jobs.find((j) => j.id === flow.jobIds[0]);
  if (!job || !job.enabled || job.ownerId !== bot.ownerId || job.steps.length !== 1) return null;
  if (others.some((f) => f.jobIds.includes(job.id)) || all.scheduledJobIds.has(job.id)) return null;
  const texts = toTexts(job.steps[0]);
  const extras = toExtras(job.steps[0]);
  return texts && extras && fits(TextsSchema, texts) && isFilled({ texts, extras }) ? { ...base, job, texts, extras, agent: null } : null;
}

const EVENT_TYPES: FlowEventType[] = ['message', 'request', 'notice'];

/** 会作用于这个机器人的流程，消息在前，同类按运行顺序排列 */
async function loadReplies(bot: BotConfig) {
  const owner = bot.ownerId!;
  const [flows, triggers, jobs, agents, tasks, toolAgentIds, bots] = await Promise.all([
    storage.listFlowsForUser(owner),
    storage.listTriggersForUser(owner),
    storage.listJobsForUser(owner),
    storage.getLlmAgentsByOwner(owner),
    storage.listScheduledTasksForUser(owner),
    storage.getAgentIdsUsedByTools(owner),
    storage.getBots(owner),
  ]);
  const all = { flows, triggers, jobs, agents, scheduledJobIds: new Set(tasks.map((t) => t.jobId)) };
  const byId = new Map(triggers.map((t) => [t.id, t]));
  const triggersOf = (flow: Flow) => flow.triggerIds.flatMap((id) => byId.get(id) ?? []);
  const reaches = (flow: Flow, { id, platform }: BotConfig) =>
    triggersOf(flow).some(({ scope }) =>
      TriggerScopeChecker.passes({ platform, botId: id } as BotEvent, bot as unknown as Bot, { adapter: scope?.adapter }),
    );
  const items = flows
    .filter((f) => reaches(f, bot))
    .sort(
      (a, b) =>
        EVENT_TYPES.indexOf(a.eventType) - EVENT_TYPES.indexOf(b.eventType) ||
        a.priority - b.priority ||
        b.createdAt - a.createdAt,
    )
    .map((flow) => ({
      flow,
      parts: flow.eventType === 'message' ? simpleParts(bot, flow, all) : null,
      describe: () => ({
        own: flow.ownerId === owner,
        eventType: flow.eventType,
        conditions: triggersOf(flow).map(({ match }) => ({ type: match.type, pattern: match.pattern })),
        agentName: flow.targetKind === 'agent' ? (agents.find((a) => a.id === flow.llmAgentId)?.name ?? '') : null,
        steps: flow.jobIds.flatMap((id) => jobs.find((j) => j.id === id)?.steps.map((step) => step.type) ?? []),
        elsewhere: bots.some((other) => other.id !== bot.id && reaches(flow, other)),
      }),
    }));
  const agentUses = (id: string) =>
    flows.filter((f) => f.llmAgentId === id).length +
    jobs.filter((j) => j.steps.some((s) => s.type === 'llm_agent' && s.config.agentId === id)).length +
    toolAgentIds.filter((x) => x === id).length;
  return { items, agentUses };
}

export async function listAutoReplies(bot: BotConfig): Promise<AutoReply[]> {
  const { items, agentUses } = await loadReplies(bot);
  return items.map(({ flow, parts, describe }) => {
    const base = { id: flow.id, name: flow.name, enabled: flow.enabled, early: isEarly(flow) };
    if (!parts) return { ...base, kind: 'advanced', ...describe() };
    const { words, where, agent } = parts;
    if (!agent) return { ...base, kind: 'text', words, where, texts: parts.texts, extras: parts.extras };
    return {
      ...base,
      kind: 'ai',
      words,
      where,
      prompt: agent.presetSystemPrompt ?? '',
      modelId: agent.configuredModelId ?? null,
      agentId: agent.id,
      shared: agentUses(agent.id) > 1,
    };
  });
}

/** parts 为 null 表示结构复杂，只能开关 */
export async function findAutoReply(
  bot: BotConfig,
  flowId: string,
): Promise<{ flow: Flow; parts: Parts | null; shared: boolean } | null> {
  const { items, agentUses } = await loadReplies(bot);
  const item = items.find((i) => i.flow.id === flowId);
  if (!item || item.flow.ownerId !== bot.ownerId) return null;
  const { flow, parts } = item;
  return { flow, parts, shared: parts?.agent ? agentUses(parts.agent.id) > 1 : false };
}

/** 保存修改。先改内容，最后改流程，中途失败时重新保存一次即可 */
export async function updateAutoReply(
  bot: BotConfig,
  { flow, trigger, job, agent, words: oldWords, where: oldWhere }: Parts,
  change: AutoReplyUpdate,
  priority: number | null,
): Promise<void> {
  const words = change.words ?? oldWords;
  const where = change.where ?? oldWhere;
  const wordsChanged = words.join('\n') !== oldWords.join('\n');
  // 用户自己起的名称不动
  const autoNamed = flow.name === (await autoReplyName(bot, oldWords));
  const name = autoNamed ? await autoReplyName(bot, words) : flow.name;

  if (job && change.texts) await storage.updateJob({ ...job, name, steps: [toStep(name, change.texts, change.extras)] });
  // Agent 的名称和流程一致，说明是一起建的，继续保持一致
  const agentName = agent?.name === flow.name ? name : agent?.name;
  if (agent && (change.prompt !== undefined || change.modelId !== undefined || agentName !== agent.name)) {
    await storage.saveLlmAgent(agent.ownerId, {
      id: agent.id,
      name: agentName!,
      configuredModelId: change.modelId ?? agent.configuredModelId,
      presetSystemPrompt: (change.prompt ?? agent.presetSystemPrompt) || undefined,
      extraJson: agent.extraJson,
    });
  }
  if (wordsChanged || where !== oldWhere) {
    await storage.updateTrigger({
      ...trigger,
      name,
      match: wordsChanged ? toMatch(words) : trigger.match,
      permission: { ...trigger.permission, allowEnvironments: environments(where) },
    });
  }
  await storage.updateFlow({
    ...flow,
    name,
    enabled: change.enabled ?? flow.enabled,
    priority: priority ?? flow.priority,
  });
}

/** 连同只为它建的触发器和步骤一起删除；keepAgent 时留下 Agent */
export async function deleteAutoReply({ flow, trigger, job, agent }: Parts, keepAgent: boolean): Promise<void> {
  await storage.deleteFlow(flow.id, flow.ownerId);
  await storage.deleteTrigger(trigger.id, trigger.ownerId);
  if (job) await storage.deleteJob(job.id, job.ownerId);
  const plainAgent = agent && !agent.toolIds.length && !agent.mcpServerIds.length && !agent.skillIds.length;
  // 在 Agent 页面建的、改过名称的、配了技能或工具的，都是用户专门准备的，留着
  if (plainAgent && agent.name === flow.name && !keepAgent) await storage.deleteLlmAgent(agent.id, agent.ownerId);
}
