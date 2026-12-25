import type { Flow } from '@/types';
import type { FlowExecutionResult } from './types';

const ACTIONS = ['send_message', 'random_reply', 'call_api', 'ask_human', 'ask_customer', 'forward_message', 'handle_request', 'recall_message', 'moderate_member', 'customer_tag'];

/** 已经发出过消息、叫过主人或请求过外部网址 */
export const hasActed = (r: FlowExecutionResult) =>
  r.jobs.some((j) =>
    j.steps.some(({ success, data }) => {
      const { type = '', maybeSent } = (data ?? {}) as { type?: string; maybeSent?: boolean };
      return (success || maybeSent) && ACTIONS.includes(type);
    }),
  );

/** 对方接着又发了一条，这条由后一条一起回答 */
export const isMerged = (r: FlowExecutionResult) =>
  r.jobs.some((j) => j.steps.some(({ data }) => (data as { merged?: boolean } | undefined)?.merged === true));

/** 画布里走到没有下一步的分支时执行的步骤，编号以它开头 */
export const PASS = 'pass';

/** 走到了没有下一步的分支，什么也没做：这条消息留给后面的流程 */
export const isPassed = (r: FlowExecutionResult) =>
  !r.error && !hasActed(r) && r.jobs.some((j) => j.steps.at(-1)?.stepId.startsWith(`${PASS}:`));

/**
 * 流程是否需要重试：已匹配但出错，或因预算用完没能开始。
 * 未匹配属于正常结果；配置问题（未关联触发器或流水线、Job 已停用等）重试也不会成功，都不算失败。
 * 频率上限中断的也不重试：重试会从头执行，重复发送前面的消息。
 */
export function isFailedFlowResult(result: FlowExecutionResult): boolean {
  if (result.budgetExceeded) return true;
  if (!result.matched || result.configError || result.rateLimited || result.noRetry) return false;
  return Boolean(result.error) || result.jobs.some((j) => Boolean(j.error) && !j.configError);
}

/**
 * 当前 flow 执行完后是否停止处理同事件中其余 flows（按 priority 已排序的列表中「更低的」项）。
 * - globalStopAfterFirstMatch：来自 platform_settings.flowStopAfterFirstMatch，任意 flow 一旦 matched 即停止
 * - 否则仅当该 flow 配置 haltLowerPriorityAfterMatch 为 true 且本轮 matched 时停止
 */
export function shouldStopProcessingMoreFlows(
  result: FlowExecutionResult,
  flow: Flow,
  globalStopAfterFirstMatch = false,
): boolean {
  if (!result.matched || isPassed(result)) return false;
  if (globalStopAfterFirstMatch) return true;
  return flow.haltLowerPriorityAfterMatch === true;
}
