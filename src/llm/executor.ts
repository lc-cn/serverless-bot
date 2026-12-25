import { getLlmAdapter } from './registry';
import type { LlmChatRequest, LlmChatResult } from './types';

export interface LlmExecutionTarget {
  /** 标识，用于日志与计费归属 */
  label: string;
  vendorKind: string;
  request: LlmChatRequest;
  /** 不直接请求厂商时使用，如要先占用额度的内置模型 */
  chat?: () => Promise<LlmChatResult>;
  /** 出错的这次没有产生费用。设了的话，onlyRefused 时只在没有费用的情况下重试 */
  notBilled?: (error: unknown) => boolean;
  /** 可选调用后回调（如计费落账） */
  afterCall?: (outcome: {
    ok: boolean;
    result?: LlmChatResult;
    error?: unknown;
    latencyMs: number;
  }) => Promise<void>;
}

export interface ExecuteWithFallbackOptions {
  /** 每个目标失败后的重试次数（默认 0，上限 3） */
  retries?: number;
  /** 只重试明确没有生成回答的错误；超时不算，再等一轮太久，也可能重复计费 */
  onlyRefused?: boolean;
  /** 初始退避毫秒（默认 400） */
  retryDelayMs?: number;
}

const REFUSED = /HTTP (429|500|502|503|529)|ECONNRESET|fetch failed/i;
const TEMPORARY = /HTTP (429|500|502|503|504|529)|AbortError|timeout|ECONNRESET|fetch failed/i;

function isRetryableError(err: unknown, onlyRefused = false): boolean {
  // 原因可能在里层：内置模型给用户看的错误不带原文，网络错误外面包着 fetch failed
  const parts: string[] = [];
  for (let e = err, depth = 0; e != null && depth < 5; depth++) {
    parts.push(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    e = e instanceof Error ? e.cause : undefined;
  }
  return (onlyRefused ? REFUSED : TEMPORARY).test(parts.join('\n'));
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * 按顺序执行主模型与 Fallback 故障转移链；支持可重试错误退避重试。
 */
export async function executeLlmWithFallback(
  targets: LlmExecutionTarget[],
  opts: ExecuteWithFallbackOptions = {},
): Promise<{ result: LlmChatResult; usedTarget: LlmExecutionTarget; attempts: number }> {
  if (targets.length === 0) {
    throw new Error('No LLM execution targets configured');
  }

  const maxRetries = Math.min(3, Math.max(0, Math.floor(opts.retries ?? 0)));
  const baseDelay = Math.max(0, opts.retryDelayMs ?? 400);
  let totalAttempts = 0;
  let lastError: unknown;

  for (const target of targets) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      totalAttempts += 1;
      const started = Date.now();
      try {
        const result = target.chat
          ? await target.chat()
          : await getLlmAdapter(target.vendorKind).chat(target.request);
        const latencyMs = Date.now() - started;
        if (target.afterCall) {
          await target.afterCall({ ok: true, result, latencyMs });
        }
        return { result, usedTarget: target, attempts: totalAttempts };
      } catch (err) {
        lastError = err;
        const latencyMs = Date.now() - started;
        if (target.afterCall) {
          await target.afterCall({ ok: false, error: err, latencyMs }).catch(() => undefined);
        }
        const billed = opts.onlyRefused && target.notBilled && !target.notBilled(err);
        if (attempt < maxRetries && !billed && isRetryableError(err, opts.onlyRefused)) {
          await sleep(baseDelay * Math.pow(2, attempt));
          continue;
        }
        break;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'LLM call failed'));
}
