import { z } from 'zod';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import type { Bot } from '@/core/bot';
import { getLlmAdapter } from '@/llm/registry';
import { storage } from '@/lib/persistence';
import { generateId } from '@/lib/shared/utils';
import { apiMessage } from '@/lib/i18n/api-message';
import type { BotConfig, Flow, Job, LlmAgent, MessageEvent, Trigger } from '@/types';

const required = (max: number) => z.string().trim().min(1).max(max);

export const AutoReplySchema = z.object({
  /** 留空表示回复所有消息 */
  keyword: z.string().trim().max(200).default(''),
  reply: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), text: required(4000) }),
    z.object({
      kind: z.literal('ai'),
      prompt: z.string().trim().max(8000).default(''),
      /** 已经添加过的模型；不填时用 connection 新建 */
      modelId: z.string().trim().max(200).optional(),
      connection: z
        .object({
          vendorKind: required(100),
          vendorName: required(100),
          apiBaseUrl: z.url({ protocol: /^https?$/ }).max(500),
          apiKey: required(1000),
          model: required(200),
        })
        .optional(),
    }),
  ]),
});

export const AutoReplyUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  keyword: z.string().trim().max(200).optional(),
  text: required(4000).optional(),
  prompt: z.string().trim().max(8000).optional(),
  modelId: required(200).optional(),
});

export type AutoReplyInput = z.infer<typeof AutoReplySchema>;
export type AutoReplyUpdate = z.infer<typeof AutoReplyUpdateSchema>;
type AiReply = Extract<AutoReplyInput['reply'], { kind: 'ai' }>;

/** 机器人页面上的一条自动回复。结构复杂、不能在那里直接改的只有 advanced */
export type AutoReply = { id: string; name: string; enabled: boolean } & (
  | { kind: 'text'; keyword: string; text: string }
  | { kind: 'ai'; keyword: string; prompt: string; modelId: string | null; agentId: string; shared: boolean }
  | { kind: 'advanced' }
);

/** 数字小的先运行。控制台新建流程默认是 100，回复所有消息的要排在它们后面，否则会把它们全部拦下 */
const PRIORITY = { keyword: 50, all: 1000 };

/** 已经在回复这个机器人所有消息的流程，按运行顺序排列 */
export async function findCatchAllFlows(bot: BotConfig, flows: Flow[]): Promise<Flow[]> {
  const triggers = await storage.listTriggersForUser(bot.ownerId!, 'message');
  const event = { type: 'message', subType: 'private', platform: bot.platform, botId: bot.id } as MessageEvent;
  const catchAll = new Set(
    triggers
      .filter(
        ({ enabled, match, permission: p, scope }) =>
          enabled &&
          match.type === 'always' &&
          p.allowRoles.includes('normal') &&
          p.allowEnvironments.includes('private') &&
          !p.allowUsers?.length &&
          TriggerScopeChecker.passes(event, bot as unknown as Bot, scope),
      )
      .map((t) => t.id),
  );
  return flows
    .filter((f) => f.enabled && f.triggerIds.some((id) => catchAll.has(id)))
    .sort((a, b) => a.priority - b.priority);
}

/** 关键词流程不能排在会拦下后续流程的“回复所有消息”后面；优先级相同时新建的先运行 */
export function pickPriority(keyword: string, flows: Flow[], catchAll: Flow[], createdAt = Infinity): number {
  if (!keyword) return Math.max(PRIORITY.all, ...flows.map((f) => f.priority + 1));
  return Math.min(PRIORITY.keyword, ...catchAll.filter((f) => f.haltLowerPriorityAfterMatch).map((f) => (f.createdAt < createdAt ? f.priority : f.priority - 1)));
}

/** 用一句话试一下模型，地址、密钥或模型名不对时抛出模型服务返回的原因 */
export async function tryModel(connection: NonNullable<AiReply['connection']>): Promise<void> {
  const { content } = await getLlmAdapter(connection.vendorKind).chat({
    apiKey: connection.apiKey,
    baseUrl: connection.apiBaseUrl,
    model: connection.model,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    timeoutMs: 30_000,
  });
  if (!content.trim()) throw new Error('empty reply');
}

/** 建立 AI 角色，返回 Agent id。每建一项就登记撤销方法 */
export async function createAgent(
  userId: string,
  reply: AiReply,
  name: string,
  undo: (() => Promise<unknown>)[],
): Promise<string> {
  let modelId = reply.modelId;
  if (!modelId) {
    const c = reply.connection!;
    const profile = await storage.saveLlmVendorProfile(userId, {
      vendorKind: c.vendorKind,
      name: c.vendorName,
      apiBaseUrl: c.apiBaseUrl,
      apiKey: c.apiKey,
    });
    undo.push(() => storage.deleteLlmVendorProfile(profile.id, userId));
    const model = await storage.saveLlmVendorModel(userId, { profileId: profile.id, modelId: c.model });
    undo.push(() => storage.deleteLlmVendorModel(model.id, userId));
    modelId = model.id;
  }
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
  keyword: string;
  text: string | null;
  agentId: string | null;
  priority: number;
}) {
  const now = Date.now();
  const base = { name: input.name, enabled: true, ownerId: input.userId, createdAt: now, updatedAt: now };
  const trigger: Trigger = {
    ...base,
    id: `trigger_${generateId()}`,
    eventType: 'message',
    match: input.keyword
      ? { type: 'contains', pattern: input.keyword, ignoreCase: true }
      : { type: 'always', pattern: '' },
    permission: { allowRoles: ['normal', 'admin', 'owner'], allowEnvironments: ['private', 'group'] },
    scope: { adapter: { allowBotIds: [input.bot.id] } },
  };
  const job =
    input.text === null
      ? null
      : {
          ...base,
          id: `job_${generateId()}`,
          steps: [
            {
              id: `step_${generateId()}`,
              type: 'send_message' as const,
              name: input.name,
              order: 0,
              config: { messageType: 'text', content: input.text },
            },
          ],
        };
  const flow: Flow = {
    ...base,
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
export async function autoReplyName(bot: BotConfig, keyword: string): Promise<string> {
  const name = await apiMessage(keyword ? 'quickStart.keywordName' : 'quickStart.allName', { bot: bot.name, keyword });
  return Array.from(name).slice(0, 200).join('');
}

type Parts = { flow: Flow; trigger: Trigger; job: Job | null; agent: LlmAgent | null };

/** 只用于这个机器人、由一个触发器加一段文字或一个 Agent 组成的流程，可以在机器人页面直接改 */
function simpleParts(
  bot: BotConfig,
  flow: Flow,
  all: { flows: Flow[]; triggers: Trigger[]; jobs: Job[]; agents: LlmAgent[]; scheduledJobIds: Set<string> },
): Parts | null {
  if (flow.ownerId !== bot.ownerId || flow.triggerIds.length !== 1) return null;
  const others = all.flows.filter((f) => f.id !== flow.id);
  const trigger = all.triggers.find((t) => t.id === flow.triggerIds[0]);
  if (!trigger || trigger.ownerId !== bot.ownerId || others.some((f) => f.triggerIds.includes(trigger.id))) return null;
  if (!trigger.enabled || (trigger.match.type !== 'always' && trigger.match.type !== 'contains')) return null;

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
    p.allowRoles.length < 3 || p.allowEnvironments.length < 2;
  if (!onlyThisBot || limited) return null;

  if (flow.targetKind === 'agent') {
    const agent = all.agents.find((a) => a.id === flow.llmAgentId);
    return agent ? { flow, trigger, job: null, agent } : null;
  }
  if (flow.jobIds.length !== 1) return null;
  const job = all.jobs.find((j) => j.id === flow.jobIds[0]);
  if (!job || !job.enabled || job.ownerId !== bot.ownerId || job.steps.length !== 1) return null;
  if (others.some((f) => f.jobIds.includes(job.id)) || all.scheduledJobIds.has(job.id)) return null;
  const { type, config } = job.steps[0];
  const plain =
    type === 'send_message' &&
    typeof config.content === 'string' &&
    Object.keys(config).every((k) => k === 'content' || (k === 'messageType' && config.messageType === 'text'));
  return plain ? { flow, trigger, job, agent: null } : null;
}

/** 会作用于这个机器人的消息流程，按运行顺序排列 */
async function loadReplies(bot: BotConfig) {
  const owner = bot.ownerId!;
  const [flows, triggers, jobs, agents, tasks, toolAgentIds] = await Promise.all([
    storage.listFlowsForUser(owner),
    storage.listTriggersForUser(owner),
    storage.listJobsForUser(owner),
    storage.getLlmAgentsByOwner(owner),
    storage.listScheduledTasksForUser(owner),
    storage.getAgentIdsUsedByTools(owner),
  ]);
  const all = { flows, triggers, jobs, agents, scheduledJobIds: new Set(tasks.map((t) => t.jobId)) };
  const byId = new Map(triggers.map((t) => [t.id, t]));
  const events = (['private', 'group'] as const).map(
    (subType) => ({ type: 'message', subType, platform: bot.platform, botId: bot.id }) as MessageEvent,
  );
  const items = flows
    .filter(
      (f) =>
        f.eventType === 'message' &&
        f.triggerIds.some((id) => {
          const trigger = byId.get(id);
          return trigger && events.some((e) => TriggerScopeChecker.passes(e, bot as unknown as Bot, trigger.scope));
        }),
    )
    .sort((a, b) => a.priority - b.priority || b.createdAt - a.createdAt)
    .map((flow) => ({ flow, parts: simpleParts(bot, flow, all) }));
  const agentUses = (id: string) =>
    flows.filter((f) => f.llmAgentId === id).length +
    jobs.filter((j) => j.steps.some((s) => s.type === 'llm_agent' && s.config.agentId === id)).length +
    toolAgentIds.filter((x) => x === id).length;
  return { items, agentUses };
}

export async function listAutoReplies(bot: BotConfig): Promise<AutoReply[]> {
  const { items, agentUses } = await loadReplies(bot);
  return items.map(({ flow, parts }) => {
    const base = { id: flow.id, name: flow.name, enabled: flow.enabled };
    if (!parts) return { ...base, kind: 'advanced' };
    const keyword = parts.trigger.match.type === 'always' ? '' : parts.trigger.match.pattern;
    if (parts.job) return { ...base, kind: 'text', keyword, text: parts.job.steps[0].config.content as string };
    const agent = parts.agent!;
    return {
      ...base,
      kind: 'ai',
      keyword,
      prompt: agent.presetSystemPrompt ?? '',
      modelId: agent.configuredModelId ?? null,
      agentId: agent.id,
      shared: agentUses(agent.id) > 1,
    };
  });
}

export async function findAutoReply(bot: BotConfig, flowId: string): Promise<{ parts: Parts; shared: boolean } | null> {
  const { items, agentUses } = await loadReplies(bot);
  const parts = items.find((i) => i.flow.id === flowId)?.parts;
  if (!parts) return null;
  return { parts, shared: parts.agent ? agentUses(parts.agent.id) > 1 : false };
}

/** 保存修改。先改内容，最后改流程，中途失败时重新保存一次即可 */
export async function updateAutoReply(
  bot: BotConfig,
  { flow, trigger, job, agent }: Parts,
  change: AutoReplyUpdate,
  priority: number | null,
): Promise<void> {
  const oldKeyword = trigger.match.type === 'always' ? '' : trigger.match.pattern;
  const keyword = change.keyword ?? oldKeyword;
  // 用户自己起的名称不动
  const autoNamed = flow.name === (await autoReplyName(bot, oldKeyword));
  const name = autoNamed ? await autoReplyName(bot, keyword) : flow.name;

  if (job && change.text !== undefined) {
    const [step] = job.steps;
    await storage.updateJob({ ...job, name, steps: [{ ...step, config: { ...step.config, content: change.text } }] });
  }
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
  if (keyword !== oldKeyword) {
    await storage.updateTrigger({
      ...trigger,
      name,
      match: keyword ? { type: 'contains', pattern: keyword, ignoreCase: true } : { type: 'always', pattern: '' },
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
