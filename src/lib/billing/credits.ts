import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';
import type { LlmTokenUsage } from '@/llm/types';
import {
  getManagedLlmSettings,
  stripManagedModelPrefix,
  type ManagedLlmModel,
  type ManagedLlmSettings,
} from './managed-llm-settings';
import { getUserActivePlan } from './plan';

export function getCurrentBillingMonth(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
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

export function formatUsdMicros(micros: number): string {
  const usd = micros / 1_000_000;
  if (usd === 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export async function getPlatformMonthlySpendMicros(
  providerId: string,
  billingMonth = getCurrentBillingMonth(),
): Promise<number> {
  try {
    const row = await db.queryOne<{ total: number | string | null }>(
      `SELECT COALESCE(SUM(cost_usd_micros), 0) AS total
       FROM llm_usage_ledger
       WHERE provider_id = ? AND billing_month = ? AND source = 'managed' AND status = 'ok'`,
      [providerId, billingMonth],
    );
    return Number(row?.total ?? 0);
  } catch (e) {
    console.warn('[credits] 查询平台月度支出失败（可能未执行迁移 006）', e);
    return 0;
  }
}

export async function getUserMonthlyManagedSpendMicros(
  userId: string,
  billingMonth = getCurrentBillingMonth(),
): Promise<number> {
  try {
    const row = await db.queryOne<{ total: number | string | null }>(
      `SELECT COALESCE(SUM(cost_usd_micros), 0) AS total
       FROM llm_usage_ledger
       WHERE user_id = ? AND billing_month = ? AND source = 'managed' AND status = 'ok'`,
      [userId, billingMonth],
    );
    return Number(row?.total ?? 0);
  } catch (e) {
    console.warn('[credits] 查询用户月度支出失败（可能未执行迁移 006）', e);
    return 0;
  }
}

export interface ManagedLlmResolution {
  settings: ManagedLlmSettings;
  model: ManagedLlmModel;
  billingMonth: string;
  downgradedFrom?: string;
}

export class ManagedLlmQuotaError extends Error {
  constructor(
    readonly code:
      | 'MANAGED_DISABLED'
      | 'MODEL_NOT_FOUND'
      | 'PLAN_REQUIRED'
      | 'USER_CREDIT_EXHAUSTED'
      | 'ULTRA_POOL_EXHAUSTED',
    message: string,
  ) {
    super(message);
    this.name = 'ManagedLlmQuotaError';
  }
}

/**
 * 在调用平台内置 Claude 模型前进行双重额度校验：
 * 1. 用户订阅权限与个人月度 AI 额度
 * 2. 平台 Ultra 订阅 $200/月总预算池硬熔断 / 自动降级
 */
export async function resolveAndCheckManagedLlm(
  userId: string,
  modelRef: string,
  opts?: { bypassPlanCheck?: boolean },
): Promise<ManagedLlmResolution> {
  const settings = await getManagedLlmSettings();
  if (!settings.enabled || !settings.apiKey.trim()) {
    throw new ManagedLlmQuotaError(
      'MANAGED_DISABLED',
      '平台内置 Claude 模型池尚未启用或未配置上游凭据，请联系管理员在「设置 → 商业化计费」中配置。',
    );
  }

  const targetId = stripManagedModelPrefix(modelRef);
  let model = settings.models.find((m) => m.id === targetId && m.enabled);
  if (!model) {
    throw new ManagedLlmQuotaError(
      'MODEL_NOT_FOUND',
      `内置模型不存在或已停用：${targetId}`,
    );
  }

  const billingMonth = getCurrentBillingMonth();

  if (!opts?.bypassPlanCheck) {
    const plan = await getUserActivePlan(userId);
    if (!plan.allowManagedModels || (model.requiresPaidPlan && !plan.paid)) {
      throw new ManagedLlmQuotaError(
        'PLAN_REQUIRED',
        `当前套餐（${plan.tierName}）不支持调用内置模型 ${model.displayName}，请升级订阅或改用自定义 API Key。`,
      );
    }

    if (plan.monthlyCreditUsdMicros > 0) {
      const userSpent = await getUserMonthlyManagedSpendMicros(userId, billingMonth);
      if (userSpent >= plan.monthlyCreditUsdMicros) {
        throw new ManagedLlmQuotaError(
          'USER_CREDIT_EXHAUSTED',
          `本月内置 AI 额度已用完（已用 ${formatUsdMicros(userSpent)} / 限额 ${formatUsdMicros(plan.monthlyCreditUsdMicros)}），请升级套餐或切换至自定义 API Key。`,
        );
      }
    }
  }

  let downgradedFrom: string | undefined;
  if (settings.monthlyBudgetUsdMicros > 0) {
    const poolSpent = await getPlatformMonthlySpendMicros(settings.providerId, billingMonth);
    if (poolSpent >= settings.monthlyBudgetUsdMicros) {
      if (
        settings.exhaustedAction === 'fallback' &&
        settings.fallbackModelId &&
        settings.fallbackModelId !== model.id
      ) {
        const fb = settings.models.find((m) => m.id === settings.fallbackModelId && m.enabled);
        if (fb) {
          downgradedFrom = model.id;
          model = fb;
        } else {
          throw new ManagedLlmQuotaError(
            'ULTRA_POOL_EXHAUSTED',
            `平台本月 Ultra 额度池已达上限（${formatUsdMicros(settings.monthlyBudgetUsdMicros)}），暂无法调用内置模型。`,
          );
        }
      } else {
        throw new ManagedLlmQuotaError(
          'ULTRA_POOL_EXHAUSTED',
          `平台本月 Ultra 额度池已达上限（${formatUsdMicros(settings.monthlyBudgetUsdMicros)}），已触发熔断保护，请稍后或切换自定义 API Key。`,
        );
      }
    }
  }

  return { settings, model, billingMonth, downgradedFrom };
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

export async function recordLlmUsage(input: RecordLlmUsageInput): Promise<void> {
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
  errorMessage: string | null;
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
      error_message: string | null;
      created_at: number;
    }>(
      `SELECT id, source, provider_id, model_id, protocol, billing_month,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              cost_usd_micros, latency_ms, status, error_message, created_at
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
      errorMessage: r.error_message,
      createdAt: Number(r.created_at),
    }));
  } catch {
    return [];
  }
}

export async function getUserMonthlyUsageStats(
  userId: string,
  billingMonth = getCurrentBillingMonth(),
): Promise<{
  managedSpendMicros: number;
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}> {
  try {
    const row = await db.queryOne<{
      managed_spend: number | string | null;
      total_requests: number | string | null;
      total_input: number | string | null;
      total_output: number | string | null;
    }>(
      `SELECT
        COALESCE(SUM(CASE WHEN source = 'managed' AND status = 'ok' THEN cost_usd_micros ELSE 0 END), 0) AS managed_spend,
        COUNT(*) AS total_requests,
        COALESCE(SUM(input_tokens), 0) AS total_input,
        COALESCE(SUM(output_tokens), 0) AS total_output
       FROM llm_usage_ledger
       WHERE user_id = ? AND billing_month = ?`,
      [userId, billingMonth],
    );
    return {
      managedSpendMicros: Number(row?.managed_spend ?? 0),
      totalRequests: Number(row?.total_requests ?? 0),
      totalInputTokens: Number(row?.total_input ?? 0),
      totalOutputTokens: Number(row?.total_output ?? 0),
    };
  } catch {
    return { managedSpendMicros: 0, totalRequests: 0, totalInputTokens: 0, totalOutputTokens: 0 };
  }
}

export async function getPlatformPoolStats(
  providerId: string,
  billingMonth = getCurrentBillingMonth(),
): Promise<{
  spentUsdMicros: number;
  requestCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}> {
  try {
    const row = await db.queryOne<{
      spent: number | string | null;
      req_count: number | string | null;
      total_input: number | string | null;
      total_output: number | string | null;
    }>(
      `SELECT
        COALESCE(SUM(CASE WHEN status = 'ok' THEN cost_usd_micros ELSE 0 END), 0) AS spent,
        COUNT(*) AS req_count,
        COALESCE(SUM(input_tokens), 0) AS total_input,
        COALESCE(SUM(output_tokens), 0) AS total_output
       FROM llm_usage_ledger
       WHERE provider_id = ? AND billing_month = ? AND source = 'managed'`,
      [providerId, billingMonth],
    );
    return {
      spentUsdMicros: Number(row?.spent ?? 0),
      requestCount: Number(row?.req_count ?? 0),
      totalInputTokens: Number(row?.total_input ?? 0),
      totalOutputTokens: Number(row?.total_output ?? 0),
    };
  } catch {
    return { spentUsdMicros: 0, requestCount: 0, totalInputTokens: 0, totalOutputTokens: 0 };
  }
}
