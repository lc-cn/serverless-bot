import { z } from 'zod';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

export const MANAGED_MODEL_PREFIX = 'managed:';
export const MANAGED_LLM_SETTINGS_ID = 'managed_llm';
/** 平台每月 API 预算的默认值 $200（1 USD = 1_000_000 micros） */
export const DEFAULT_MONTHLY_BUDGET_MICROS = 200_000_000;

export function isManagedModelRef(ref: string | null | undefined): boolean {
  return typeof ref === 'string' && ref.startsWith(MANAGED_MODEL_PREFIX);
}

export function stripManagedModelPrefix(ref: string): string {
  return ref.startsWith(MANAGED_MODEL_PREFIX) ? ref.slice(MANAGED_MODEL_PREFIX.length) : ref;
}

export function toManagedModelRef(modelId: string): string {
  return `${MANAGED_MODEL_PREFIX}${stripManagedModelPrefix(modelId)}`;
}

export const managedLlmModelSchema = z.object({
  id: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).default(''),
  /** 发往上游 API 的实际 model 字段 */
  upstreamModel: z.string().trim().min(1).max(200),
  /** 每百万输入 Token 价格（micro-USD，如 $3.00 = 3_000_000） */
  inputPricePerMtokMicros: z.number().int().min(0).max(1_000_000_000),
  /** 每百万输出 Token 价格（micro-USD，如 $15.00 = 15_000_000） */
  outputPricePerMtokMicros: z.number().int().min(0).max(1_000_000_000),
  /** 每百万缓存读取 Token 价格（micro-USD） */
  cacheReadPricePerMtokMicros: z.number().int().min(0).max(1_000_000_000).default(0),
  /** 每百万缓存写入 Token 价格（micro-USD） */
  cacheWritePricePerMtokMicros: z.number().int().min(0).max(1_000_000_000).default(0),
  /** 是否仅付费订阅用户可用 */
  requiresPaidPlan: z.boolean().default(true),
  enabled: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

export type ManagedLlmModel = z.infer<typeof managedLlmModelSchema>;

export const managedLlmSettingsSchema = z.object({
  enabled: z.boolean(),
  providerId: z.string().trim().min(1).max(64).default('builtin'),
  providerName: z.string().trim().min(1).max(120).default('内置 AI'),
  /** 支持原生 Anthropic Messages、OpenAI 兼容网关、或 Google Gemini 原生协议 */
  protocol: z.enum(['anthropic', 'openai_compatible', 'gemini']).default('anthropic'),
  apiBaseUrl: z.string().trim().max(500).default('https://api.anthropic.com/v1'),
  apiKey: z.string().default(''),
  /** 可选高级 HTTP 定制 JSON（与厂商 Profile 的 extra_json 相同结构，如 { "http": { "auth": "bearer" } }） */
  extraJson: z.string().max(4000).default(''),
  /** 全站每月的 API 预算（micro-USD），用完就停；0 表示不限 */
  monthlyBudgetUsdMicros: z.number().int().min(0).max(100_000_000_000).default(DEFAULT_MONTHLY_BUDGET_MICROS),
  /** 每次回答最多生成多少 token，用户的设置不能超过它 */
  maxOutputTokens: z.number().int().min(100).max(32_000).default(2000),
  /** 预算预警百分比（1-100） */
  budgetAlertPercent: z.number().int().min(1).max(100).default(80),
  /** 预算不够用所选模型时：block 停止 | fallback 换成较便宜的备用模型，直到预算用完 */
  exhaustedAction: z.enum(['block', 'fallback']).default('block'),
  fallbackModelId: z.string().trim().max(120).default(''),
  models: z.array(managedLlmModelSchema).max(50),
});

export type ManagedLlmSettings = z.infer<typeof managedLlmSettingsSchema>;

/** 价格取自 https://platform.claude.com/docs/en/about-claude/pricing（2026-12），调整后在控制台修改 */
export const DEFAULT_MANAGED_MODELS: ManagedLlmModel[] = [
  {
    id: 'claude-sonnet-5-6',
    displayName: 'Claude Sonnet 5.6',
    description: '速度和能力均衡，适合日常对话和使用工具',
    upstreamModel: 'claude-sonnet-5-6',
    inputPricePerMtokMicros: 2_000_000,
    outputPricePerMtokMicros: 10_000_000,
    cacheReadPricePerMtokMicros: 100_000,
    cacheWritePricePerMtokMicros: 2_500_000,
    requiresPaidPlan: true,
    enabled: true,
    isDefault: true,
  },
  {
    id: 'claude-opus-5-6',
    displayName: 'Claude Opus 5.6',
    description: '适合复杂的推理和多步任务',
    upstreamModel: 'claude-opus-5-6',
    inputPricePerMtokMicros: 4_000_000,
    outputPricePerMtokMicros: 20_000_000,
    cacheReadPricePerMtokMicros: 200_000,
    cacheWritePricePerMtokMicros: 5_000_000,
    requiresPaidPlan: true,
    enabled: true,
    isDefault: false,
  },
  {
    id: 'claude-haiku-5-5',
    displayName: 'Claude Haiku 5.5',
    description: '速度快、价格低，适合大量的客服问答',
    upstreamModel: 'claude-haiku-5-5',
    inputPricePerMtokMicros: 100_000,
    outputPricePerMtokMicros: 500_000,
    cacheReadPricePerMtokMicros: 10_000,
    cacheWritePricePerMtokMicros: 125_000,
    requiresPaidPlan: false,
    enabled: true,
    isDefault: false,
  },
];

export const DEFAULT_MANAGED_LLM_SETTINGS: ManagedLlmSettings = {
  enabled: false,
  providerId: 'builtin',
  providerName: '内置 AI',
  protocol: 'anthropic',
  apiBaseUrl: 'https://api.anthropic.com/v1',
  apiKey: '',
  extraJson: '',
  monthlyBudgetUsdMicros: DEFAULT_MONTHLY_BUDGET_MICROS,
  maxOutputTokens: 2000,
  budgetAlertPercent: 80,
  exhaustedAction: 'block',
  fallbackModelId: 'claude-haiku-5-5',
  models: DEFAULT_MANAGED_MODELS,
};

function openOrEmpty(value: string, context: string): string {
  if (!value) return '';
  try {
    return openString(value, context);
  } catch (error) {
    console.error(`[managed-llm] ${context} 无法解密，请重新填写`, error);
    return '';
  }
}

export function mapManagedLlmSecrets(
  settings: ManagedLlmSettings,
  fn: (value: string, context: string) => string,
): ManagedLlmSettings {
  return {
    ...settings,
    apiKey: settings.apiKey ? fn(settings.apiKey, 'managed_llm:apiKey') : '',
  };
}

let cache: { at: number; value: ManagedLlmSettings } | null = null;
const CACHE_MS = 5000;

export function clearManagedLlmCache(): void {
  cache = null;
}

/** 直接从数据库读取，读不到时抛错，避免管理员用默认值覆盖原来的设置 */
export async function readManagedLlmSettings(): Promise<ManagedLlmSettings> {
  const row = await db.queryOne<{ settings_json: string }>(
    'SELECT settings_json FROM platform_settings WHERE id = ?',
    [MANAGED_LLM_SETTINGS_ID],
  );
  const value = row?.settings_json
    ? mapManagedLlmSecrets(managedLlmSettingsSchema.parse(JSON.parse(row.settings_json)), openOrEmpty)
    : DEFAULT_MANAGED_LLM_SETTINGS;
  cache = { at: Date.now(), value };
  return value;
}

/** 读取失败时按没有启用处理 */
export async function getManagedLlmSettings(): Promise<ManagedLlmSettings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    return await readManagedLlmSettings();
  } catch (e) {
    console.error('[managed-llm] 读取配置失败，按没有启用处理', e);
    return DEFAULT_MANAGED_LLM_SETTINGS;
  }
}

export async function saveManagedLlmSettings(settings: ManagedLlmSettings): Promise<void> {
  const sealed = mapManagedLlmSecrets(settings, sealString);
  const json = JSON.stringify(sealed);
  const now = new Date().toISOString();
  await db.execute(
    getSqlDialect() === 'mysql'
      ? `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json), updated_at = VALUES(updated_at)`
      : `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    [MANAGED_LLM_SETTINGS_ID, json, now],
  );
  cache = null;
}
