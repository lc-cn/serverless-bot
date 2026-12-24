import { getLlmAdapter } from './registry';
import type { LlmChatRequest, LlmChatResult } from './types';

export interface LlmExecutionTarget {
  /** 标识，用于日志与计费归属 */
  label: string;
  vendorKind: string;
  request: LlmChatRequest;
  /** 可选前置校验（如托管模型的预算检查） */
  beforeCall?: () => Promise<void>;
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
  /** 初始退避毫秒（默认 400） */
  retryDelayMs?: number;
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /HTTP (429|500|502|503|504)|AbortError|timeout|ECONNRESET|fetch failed/i.test(msg);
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
    const adapter = getLlmAdapter(target.vendorKind);
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      totalAttempts += 1;
      const started = Date.now();
      try {
        if (target.beforeCall) {
          await target.beforeCall();
        }
        const result = await adapter.chat(target.request);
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
        if (attempt < maxRetries && isRetryableError(err)) {
          await sleep(baseDelay * Math.pow(2, attempt));
          continue;
        }
        break;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'LLM call failed'));
}
