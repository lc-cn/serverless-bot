import { z } from 'zod';
import { TriggerScopeChecker } from '@/core/flow/trigger-scope-checker';
import type { Bot } from '@/core/bot';
import { getLlmAdapter } from '@/llm/registry';
import { storage } from '@/lib/persistence';
import { generateId } from '@/lib/shared/utils';
import type { BotConfig, Flow, MessageEvent, Trigger } from '@/types';

const required = (max: number) => z.string().trim().min(1).max(max);

export const QuickStartSchema = z.object({
  botId: required(200),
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

export type QuickStartInput = z.infer<typeof QuickStartSchema>;
type AiReply = Extract<QuickStartInput['reply'], { kind: 'ai' }>;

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
export function pickPriority(keyword: string, flows: Flow[], catchAll: Flow[]): number {
  if (!keyword) return Math.max(PRIORITY.all, ...flows.map((f) => f.priority + 1));
  return Math.min(PRIORITY.keyword, ...catchAll.filter((f) => f.haltLowerPriorityAfterMatch).map((f) => f.priority));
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
