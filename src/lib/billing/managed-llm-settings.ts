import { z } from 'zod';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

export const MANAGED_MODEL_PREFIX = 'managed:';
export const MANAGED_LLM_SETTINGS_ID = 'managed_llm';
/** Ultra 订阅默认每月 $200.00 额度（1 USD = 1_000_000 micros） */
export const DEFAULT_ULTRA_MONTHLY_BUDGET_MICROS = 200_000_000;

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
  providerId: z.string().trim().min(1).max(64).default('ultra_claude'),
  providerName: z.string().trim().min(1).max(120).default('Ultra Claude 订阅额度池'),
  /** 支持原生 Anthropic Messages、OpenAI 兼容网关、或 Google Gemini 原生协议 */
  protocol: z.enum(['anthropic', 'openai_compatible', 'gemini']).default('anthropic'),
  apiBaseUrl: z.string().trim().max(500).default('https://api.anthropic.com/v1'),
  apiKey: z.string().default(''),
  /** 可选高级 HTTP 定制 JSON（与厂商 Profile 的 extra_json 相同结构，如 { "http": { "auth": "bearer" } }） */
  extraJson: z.string().max(4000).default(''),
  /** 全局月度预算池上限（micro-USD），默认 $200.00 = 200_000_000；0 表示不限 */
  monthlyBudgetUsdMicros: z.number().int().min(0).max(100_000_000_000).default(DEFAULT_ULTRA_MONTHLY_BUDGET_MICROS),
  /** 预算预警百分比（1-100） */
  budgetAlertPercent: z.number().int().min(1).max(100).default(80),
  /** 达到全局月度预算上限时的策略：block 直接熔断 | fallback 降级到指定备用模型 */
  exhaustedAction: z.enum(['block', 'fallback']).default('block'),
  fallbackModelId: z.string().trim().max(120).default(''),
  models: z.array(managedLlmModelSchema).max(50),
});

export type ManagedLlmSettings = z.infer<typeof managedLlmSettingsSchema>;

export const DEFAULT_MANAGED_CLAUDE_MODELS: ManagedLlmModel[] = [
  {
    id: 'claude-sonnet-4-6',
    displayName: 'Claude Sonnet 4.6（内置）',
    description: '均衡速度与推理能力，适合日常对话、工具调用与自动化流程',
    upstreamModel: 'claude-sonnet-4-6',
    inputPricePerMtokMicros: 3_000_000,
    outputPricePerMtokMicros: 15_000_000,
    cacheReadPricePerMtokMicros: 300_000,
    cacheWritePricePerMtokMicros: 3_750_000,
    requiresPaidPlan: true,
    enabled: true,
    isDefault: true,
  },
  {
    id: 'claude-opus-4-6',
    displayName: 'Claude Opus 4.6（内置旗舰）',
    description: '最强深度推理与复杂 Agent 任务模型，支持 Extended Thinking',
    upstreamModel: 'claude-opus-4-6',
    inputPricePerMtokMicros: 15_000_000,
    outputPricePerMtokMicros: 75_000_000,
    cacheReadPricePerMtokMicros: 1_500_000,
    cacheWritePricePerMtokMicros: 18_750_000,
    requiresPaidPlan: true,
    enabled: true,
    isDefault: false,
  },
  {
    id: 'claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5（内置轻量）',
    description: '极速低成本模型，适合高频客服问答、意图分类与免费试用',
    upstreamModel: 'claude-haiku-4-5-20251001',
    inputPricePerMtokMicros: 800_000,
    outputPricePerMtokMicros: 4_000_000,
    cacheReadPricePerMtokMicros: 80_000,
    cacheWritePricePerMtokMicros: 1_000_000,
    requiresPaidPlan: false,
    enabled: true,
    isDefault: false,
  },
];

export const DEFAULT_MANAGED_LLM_SETTINGS: ManagedLlmSettings = {
  enabled: false,
  providerId: 'ultra_claude',
  providerName: 'Ultra Claude 订阅额度池',
  protocol: 'anthropic',
  apiBaseUrl: 'https://api.anthropic.com/v1',
  apiKey: '',
  extraJson: '',
  monthlyBudgetUsdMicros: DEFAULT_ULTRA_MONTHLY_BUDGET_MICROS,
  budgetAlertPercent: 80,
  exhaustedAction: 'block',
  fallbackModelId: 'claude-haiku-4-5',
  models: DEFAULT_MANAGED_CLAUDE_MODELS,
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

export async function readManagedLlmSettings(): Promise<ManagedLlmSettings> {
  try {
    const row = await db.queryOne<{ settings_json: string }>(
      'SELECT settings_json FROM platform_settings WHERE id = ?',
      [MANAGED_LLM_SETTINGS_ID],
    );
    if (!row?.settings_json) {
      cache = { at: Date.now(), value: DEFAULT_MANAGED_LLM_SETTINGS };
      return DEFAULT_MANAGED_LLM_SETTINGS;
    }
    const parsed = managedLlmSettingsSchema.parse(JSON.parse(row.settings_json));
    const value = mapManagedLlmSecrets(parsed, openOrEmpty);
    cache = { at: Date.now(), value };
    return value;
  } catch (e) {
    console.warn('[managed-llm] 读取配置失败，使用默认值', e);
    return DEFAULT_MANAGED_LLM_SETTINGS;
  }
}

export async function getManagedLlmSettings(): Promise<ManagedLlmSettings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  return readManagedLlmSettings();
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
