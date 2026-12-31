import type { BotEvent, Flow, Job } from '@/types';
import type { Bot } from '../bot';
import type { FlowRequestKind } from '@/lib/security/rate-limit';

/** 来自 platform_settings，注入 Job 供步骤读取（call_api、llm_agent 等） */
export interface FlowPlatformRuntimeOptions {
  stopAfterFirstMatchGlobal: boolean;
  callApiDefaultTimeoutMs: number;
  callApiMaxTimeoutMs: number | null;
  /** 免费版用户每分钟的请求上限，0 表示不限 */
  perMinute: Record<FlowRequestKind, number>;
  llmAgentMaxToolRounds: number;
}

/**
 * Job 执行上下文
 */
export interface JobContext {
  event: BotEvent;
  bot: Bot;
  flow: Flow;
  job: Job;
  variables: Record<string, unknown>;
  stepResults: StepResult[];
  /** 绝对时间戳（ms）；若设置，步骤开始前与 delay 会尊重剩余时间 */
  flowDeadlineAt?: number;
  /** AI 在这次处理里答过的话，存聊天记录时用来认出哪条是 AI 答的 */
  aiAnswers?: Set<string>;
  /** 平台级运行时参数（FlowProcessor 从数据库注入） */
  platform?: FlowPlatformRuntimeOptions;
}

export type RateLimitScope = 'owner' | 'chatter';

/**
 * Step 执行结果
 */
export interface StepResult {
  stepId: string;
  success: boolean;
  data?: unknown;
  error?: string;
  /** 次数用完：owner 是机器人主人的每分钟上限，chatter 是主人给每个聊天的人设的每日上限 */
  rateLimited?: RateLimitScope;
  duration: number;
}

/**
 * Job 执行结果
 */
export interface JobResult {
  jobId: string;
  executed: boolean;
  steps: StepResult[];
  error?: string;
  /** 因配置问题没有运行（如 Job 被停用或删除），重试也不会成功 */
  configError?: boolean;
  /** 因频率上限中断，不重试：重试会从头执行，重复发送前面的消息 */
  rateLimited?: RateLimitScope;
  duration: number;
}

/**
 * Flow 执行结果
 */
export interface FlowExecutionResult {
  flowId: string;
  matched: boolean;
  executed: boolean;
  jobs: JobResult[];
  error?: string;
  /** 执行预算在开始前就已用完，本流程没有机会运行 */
  budgetExceeded?: boolean;
  /** 因流程配置不完整没有运行，重试也不会成功 */
  configError?: boolean;
  /** 因频率上限中断，不重试 */
  rateLimited?: RateLimitScope;
  /** 出错前已经发过消息，重试会从头执行、重复发送，所以不重试 */
  noRetry?: boolean;
  duration: number;
}
