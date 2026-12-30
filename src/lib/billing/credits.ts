import { db } from '@/lib/data-layer';
import { inBackground } from '@/lib/shared/in-background';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { generateId } from '@/lib/shared/utils';
import type { LlmTokenUsage } from '@/llm/types';
import type { ManagedLlmModel } from './managed-llm-settings';
import { getCurrentBillingMonth, getSiteUsage, getUserUsage } from './usage-totals';

/** 输入（含缓存）和输出合计 */
export function countTokens(usage: LlmTokenUsage | undefined): number {
  if (!usage) return 0;
  const parts = [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens];
  return parts.reduce<number>((sum, n) => sum + Math.max(0, Math.ceil(n || 0)), 0);
}

/** 按每百万 Token 价格计算本次调用成本（micro-USD，1 USD = 1_000_000） */
export function calculateUsageCostMicros(
  usage: LlmTokenUsage | undefined,
  model: Pick<
    ManagedLlmModel,
    | 'inputPricePerMtokMicros'
    | 'outputPricePerMtokMicros'
    | 'cacheReadPricePerMtokMicros'
    | 'cacheWritePricePerMtokMicros'
  >,
): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens || 0);
  const output = Math.max(0, usage.outputTokens || 0);
  const cacheRead = Math.max(0, usage.cacheReadTokens || 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens || 0);

  const raw =
    (input * model.inputPricePerMtokMicros +
      output * model.outputPricePerMtokMicros +
      cacheRead * (model.cacheReadPricePerMtokMicros ?? 0) +
      cacheWrite * (model.cacheWritePricePerMtokMicros ?? 0)) /
    1_000_000;

  if (raw <= 0) return 0;
  return Math.max(1, Math.ceil(raw));
}

export interface RecordLlmUsageInput {
  userId: string;
  agentId?: string | null;
  botId?: string | null;
  source: 'managed' | 'byok';
  providerId: string;
  modelId: string;
  protocol: string;
  usage?: LlmTokenUsage;
  costUsdMicros: number;
  latencyMs: number;
  status: 'ok' | 'error';
  errorMessage?: string | null;
  billingMonth?: string;
}

/** 只是记账，不让对方等它写完 */
export const recordLlmUsage = (input: RecordLlmUsageInput): void => inBackground(saveLlmUsage(input));

async function saveLlmUsage(input: RecordLlmUsageInput): Promise<void> {
  try {
    const now = Date.now();
    const month = input.billingMonth ?? getCurrentBillingMonth(now);
    await db.execute(
      `INSERT INTO llm_usage_ledger (
        id, user_id, agent_id, bot_id, source, provider_id, model_id, protocol,
        billing_month, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd_micros, latency_ms, status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `llmu_${generateId()}`,
        input.userId,
        input.agentId ?? null,
        input.botId ?? null,
        input.source,
        input.providerId,
        input.modelId,
        input.protocol,
        month,
        Math.max(0, Math.floor(input.usage?.inputTokens ?? 0)),
        Math.max(0, Math.floor(input.usage?.outputTokens ?? 0)),
        Math.max(0, Math.floor(input.usage?.cacheReadTokens ?? 0)),
        Math.max(0, Math.floor(input.usage?.cacheWriteTokens ?? 0)),
        Math.max(0, Math.floor(input.costUsdMicros)),
        Math.max(0, Math.floor(input.latencyMs)),
        input.status,
        input.errorMessage ? input.errorMessage.slice(0, 500) : null,
        now,
      ],
    );
    trackOneTrackServerEvent({
      event: 'llm_invocation',
      userId: input.userId,
      platform: input.botId ? 'bot' : 'server',
      properties: {
        source: input.source,
        model_id: input.modelId,
        status: input.status,
        total_tokens: countTokens(input.usage),
        latency_ms: Math.max(0, Math.floor(input.latencyMs)),
        cost_usd_micros: Math.max(0, Math.floor(input.costUsdMicros)),
      },
    });
    // 明细只留三个月，额度另外记在 ai_usage_totals
    if (Math.random() < 0.02) {
      await db.execute('DELETE FROM llm_usage_ledger WHERE user_id = ? AND created_at < ?', [
        input.userId,
        now - 90 * 24 * 60 * 60 * 1000,
      ]);
    }
  } catch (e) {
    console.warn('[credits] 写入 llm_usage_ledger 失败（可能未执行迁移 006）', e);
  }
}

export interface UsageLedgerRow {
  id: string;
  source: string;
  providerId: string;
  modelId: string;
  protocol: string;
  billingMonth: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsdMicros: number;
  latencyMs: number;
  status: string;
  createdAt: number;
}

export async function listUserUsageLedger(userId: string, limit = 30): Promise<UsageLedgerRow[]> {
  try {
    const rows = await db.query<{
      id: string;
      source: string;
      provider_id: string;
      model_id: string;
      protocol: string;
      billing_month: string;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_write_tokens: number;
      cost_usd_micros: number;
      latency_ms: number;
      status: string;
      created_at: number;
    }>(
      `SELECT id, source, provider_id, model_id, protocol, billing_month,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              cost_usd_micros, latency_ms, status, created_at
       FROM llm_usage_ledger
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [userId, Math.min(100, Math.max(1, limit))],
    );
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      providerId: r.provider_id,
      modelId: r.model_id,
      protocol: r.protocol,
      billingMonth: r.billing_month,
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      cacheReadTokens: Number(r.cache_read_tokens),
      cacheWriteTokens: Number(r.cache_write_tokens),
      costUsdMicros: Number(r.cost_usd_micros),
      latencyMs: Number(r.latency_ms),
      status: r.status,
      createdAt: Number(r.created_at),
    }));
  } catch {
    return [];
  }
}

async function ledgerTotals(where: string, params: unknown[], own = false) {
  const row = await db.queryOne<Record<'requests' | 'input' | 'output', number | string | null>>(
    `SELECT COUNT(*) AS requests,
            COALESCE(SUM(input_tokens + cache_read_tokens + cache_write_tokens), 0) AS input,
            COALESCE(SUM(output_tokens), 0) AS output
     FROM llm_usage_ledger WHERE source ${own ? '<>' : '='} 'managed' AND ${where}`,
    params,
  );
  return {
    requestCount: Number(row?.requests ?? 0),
    totalInputTokens: Number(row?.input ?? 0),
    totalOutputTokens: Number(row?.output ?? 0),
  };
}

/** 用户本月用自己的模型回答了多少 */
export const getOwnModelUsage = (userId: string, billingMonth = getCurrentBillingMonth()) =>
  ledgerTotals('user_id = ? AND billing_month = ?', [userId, billingMonth], true).catch(() => null);

/** 用户本月用掉的内置 AI 额度和明细合计 */
export async function getUserMonthlyUsageStats(userId: string, billingMonth = getCurrentBillingMonth()) {
  const [used, totals] = await Promise.all([
    getUserUsage(userId, billingMonth),
    ledgerTotals('user_id = ? AND billing_month = ?', [userId, billingMonth]),
  ]);
  return { ...used, ...totals };
}

/** 全站本月用掉的预算和明细合计 */
export async function getPlatformPoolStats(billingMonth = getCurrentBillingMonth()) {
  const [used, totals] = await Promise.all([
    getSiteUsage(billingMonth),
    ledgerTotals('billing_month = ?', [billingMonth]),
  ]);
  return { spentUsdMicros: used.costUsdMicros, ...totals };
}
