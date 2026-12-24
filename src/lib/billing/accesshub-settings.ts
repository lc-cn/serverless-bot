import { z } from 'zod';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

const limit = z.number().int().min(0).max(100_000);
const monthlyTokens = z.number().int().min(0).max(1_000_000_000_000);
const creditMicros = z.number().int().min(0).max(100_000_000_000);

export const userLimitsObjectSchema = z.object({
  maxBotsPerUser: limit,
  maxFlowsPerUser: limit,
  maxTriggersPerUser: limit,
  maxJobsPerUser: limit,
  maxScheduledTasksPerUser: limit,
  callApiPerMinutePerUser: limit,
  aiRequestsPerMinutePerUser: limit,
  botActionsPerMinutePerUser: limit,
});

export const subscriptionTierSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).default(''),
  /** AccessHub 商品标识，区分大小写；留空表示仅展示或免费档 */
  product: z.string().trim().max(120).default(''),
  /** 定价页展示文案，例如 "$9.9 / 月" 或 "¥29 / 月" */
  priceLabel: z.string().trim().max(64).default(''),
  /** 每月最多使用多少内置 AI token，0 表示不能使用 */
  monthlyTokens: monthlyTokens.default(0),
  /** 另外按费用限制（micro-USD），0 表示只按 token 限制 */
  monthlyCreditUsdMicros: creditMicros.default(0),
  allowManagedModels: z.boolean().default(true),
  limits: userLimitsObjectSchema,
  highlights: z.array(z.string().trim().max(120)).max(12).default([]),
});

export type SubscriptionTier = z.infer<typeof subscriptionTierSchema>;

export const accessHubSettingsSchema = z.object({
  enabled: z.boolean(),
  /** AccessHub 的根地址，不带末尾斜杠 */
  baseUrl: z.string(),
  token: z.string(),
  signingSecret: z.string(),
  /** AccessHub 商品里填写的项目商品标识，区分大小写（默认付费档） */
  product: z.string(),
  /** 付费版的上限；免费版用平台设置里的上限 */
  limits: userLimitsObjectSchema,
  /** 每人每月最多使用多少内置 AI token，0 表示不能使用 */
  freeMonthlyTokens: monthlyTokens.optional(),
  paidMonthlyTokens: monthlyTokens.optional(),
  /** 免费版另外按费用限制（micro-USD），0 表示只按 token 限制 */
  freeMonthlyCreditUsdMicros: creditMicros.optional(),
  /** 付费版另外按费用限制（micro-USD），0 表示只按 token 限制 */
  paidMonthlyCreditUsdMicros: creditMicros.optional(),
  /** 免费版是否允许调用平台内置模型 */
  freeAllowManagedModels: z.boolean().optional(),
  /** 默认付费版是否允许调用平台内置模型 */
  paidAllowManagedModels: z.boolean().optional(),
  /** 可选：多档商业化订阅套餐（留空则沿用单档 product + limits） */
  tiers: z.array(subscriptionTierSchema).max(10).optional(),
});

export type AccessHubSettings = z.infer<typeof accessHubSettingsSchema>;
export type AccessHubSettingsInput = z.input<typeof accessHubSettingsSchema>;

export const DEFAULT_ACCESSHUB_SETTINGS: AccessHubSettings = {
  enabled: false,
  baseUrl: '',
  token: '',
  signingSecret: '',
  product: '',
  limits: {
    maxBotsPerUser: 20,
    maxFlowsPerUser: 200,
    maxTriggersPerUser: 200,
    maxJobsPerUser: 200,
    maxScheduledTasksPerUser: 50,
    callApiPerMinutePerUser: 300,
    aiRequestsPerMinutePerUser: 300,
    botActionsPerMinutePerUser: 600,
  },
  freeMonthlyTokens: 0,
  paidMonthlyTokens: 0,
  freeMonthlyCreditUsdMicros: 0,
  paidMonthlyCreditUsdMicros: 0,
  freeAllowManagedModels: false,
  paidAllowManagedModels: true,
  tiers: [],
};

/** 与平台设置同表，各占一行 */
export const ACCESSHUB_SETTINGS_ID = 'accesshub';
const SYNC_ID = 'accesshub_sync';

/** 只加密令牌和密钥 */
export function mapAccessHubSecrets<T extends AccessHubSettingsInput>(
  settings: T,
  fn: (value: string, context: string) => string
): T {
  const apply = (key: 'token' | 'signingSecret') =>
    settings[key] && fn(settings[key], `accesshub_settings:${key}`);
  return { ...settings, token: apply('token'), signingSecret: apply('signingSecret') };
}

async function readRow(id: string): Promise<string | null> {
  const row = await db.queryOne<{ settings_json: string }>(
    'SELECT settings_json FROM platform_settings WHERE id = ?',
    [id]
  );
  return row?.settings_json ?? null;
}

async function writeRow(id: string, value: unknown): Promise<void> {
  await db.execute(
    getSqlDialect() === 'mysql'
      ? `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json), updated_at = VALUES(updated_at)`
      : `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    [id, JSON.stringify(value), new Date().toISOString()]
  );
}

let cache: { at: number; value: AccessHubSettings } | null = null;
const CACHE_MS = 5000;

/** 换了加密密钥后解不开的令牌按没有填写处理，管理员可以重新填 */
function openOrEmpty(value: string, context: string): string {
  try {
    return openString(value, context);
  } catch (error) {
    console.error(`[accesshub] ${context} 无法解密，请重新填写`, error);
    return '';
  }
}

export async function getAccessHubSettings(): Promise<AccessHubSettings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  return readAccessHubSettings();
}

/** 不经过缓存。修改设置前用它，避免把别的实例刚保存的令牌改回去 */
export async function readAccessHubSettings(): Promise<AccessHubSettings> {
  const stored = await readRow(ACCESSHUB_SETTINGS_ID);
  const value = stored
    ? mapAccessHubSecrets(accessHubSettingsSchema.parse(JSON.parse(stored)), openOrEmpty)
    : DEFAULT_ACCESSHUB_SETTINGS;
  cache = { at: Date.now(), value };
  return value;
}

export async function saveAccessHubSettings(settings: AccessHubSettingsInput): Promise<void> {
  const parsed = accessHubSettingsSchema.parse(settings);
  await writeRow(ACCESSHUB_SETTINGS_ID, mapAccessHubSecrets(parsed, sealString));
  cache = null;
}

export interface AccessHubSync {
  /** 游标属于哪个地址和令牌；换过之后从头读取，重复的事件不会重复开通 */
  source: string;
  cursor: number;
  at: number;
  ok: boolean;
  /** 无法识别而跳过的事件数，手动读取时会从头重试 */
  skipped: number;
}

export async function getAccessHubSync(): Promise<AccessHubSync | null> {
  const stored = await readRow(SYNC_ID);
  return stored ? (JSON.parse(stored) as AccessHubSync) : null;
}

export async function saveAccessHubSync(sync: AccessHubSync): Promise<void> {
  await writeRow(SYNC_ID, sync);
}
