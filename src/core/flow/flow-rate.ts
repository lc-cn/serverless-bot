import type { Step } from '@/types';
import { getPaidRateLimits } from '@/lib/billing/plan';
import { allowFlowRequest, type FlowRequestKind } from '@/lib/security/rate-limit';
import type { UserLimitKey } from '@/lib/security/user-limit-keys';
import type { JobContext, RateLimitScope } from './types';

const LABEL: Record<FlowRequestKind, string> = {
  api: 'call_api',
  ai: '大模型和 MCP 工具',
  bot: '机器人操作',
};

const PAID_KEY = {
  api: 'callApiPerMinutePerUser',
  ai: 'aiRequestsPerMinutePerUser',
  bot: 'botActionsPerMinutePerUser',
} as const satisfies Record<FlowRequestKind, UserLimitKey>;

export class FlowRateError extends Error {
  constructor(
    message: string,
    readonly scope: RateLimitScope = 'owner',
  ) {
    super(message);
  }
}

/** 流程向外发请求前调用；用户这一分钟的次数用完时抛错 */
export async function takeFlowRequest(kind: FlowRequestKind, context: JobContext): Promise<void> {
  if (!context.platform) return;
  // 没有归属的机器人按流程的归属计数，全局流程共用一份
  const payer = context.bot.ownerId || context.flow.ownerId || 'global';
  const limit = (await getPaidRateLimits(payer))?.[PAID_KEY[kind]] ?? context.platform.perMinute[kind];
  if (limit === 0) return;
  if (!(await allowFlowRequest(kind, payer, limit))) {
    throw new FlowRateError(`${LABEL[kind]}每分钟最多 ${limit} 次，请稍后再试`);
  }
}

const BOT_STEPS = new Set([
  'ask_customer',
  'call_bot',
  'send_message',
  'hardcode',
  'get_user_info',
  'get_group_info',
  'random_reply',
  'template_message',
  'forward_message',
  'handle_request',
  'recall_message',
  'moderate_member',
]);

/** 大模型一步里会请求多次，由 llm_agent 自己计数 */
export async function takeStepRequest(step: Step, context: JobContext): Promise<void> {
  if (step.type === 'call_api') return takeFlowRequest('api', context);
  // 设置了 saveAs 的这两种步骤只写变量，不发消息
  const savesOnly =
    (step.type === 'random_reply' || step.type === 'template_message') &&
    Boolean((step.config as { saveAs?: string } | undefined)?.saveAs);
  // 没填发给谁时只在控制台里提醒，不发消息
  if (step.type === 'ask_human' && step.config.target) return takeFlowRequest('bot', context);
  if (BOT_STEPS.has(step.type) && !savesOnly) return takeFlowRequest('bot', context);
}
