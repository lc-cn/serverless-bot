import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

const limit = z.number().int().min(0).max(100_000);
const monthlyTokens = z.number().int().min(0).max(1_000_000_000_000);
const creditMicros = z.number().int().min(0).max(100_000_000_000);
const code = z.string().trim().min(1).max(120);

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

const aiAllowanceSchema = z.object({
  /** 每人每月最多使用多少内置 AI token，0 表示不能使用 */
  monthlyTokens,
  /** 另外按费用限制（micro-USD），0 表示只按 token 限制 */
  monthlyCreditUsdMicros: creditMicros,
  allowManagedModels: z.boolean(),
});

/** 一个可以购买的时长 */
const skuSchema = z.object({
  code,
  months: z.number().int().min(1).max(36),
  priceCents: z.number().int().min(1).max(100_000_000),
  currency: z.literal('CNY'),
  onSale: z.boolean(),
  /** 在各收款渠道里对应的商品 */
  channels: z
    .object({
      afdian: z
        .object({
          planId: z.string().trim().regex(/^[\w-]{1,64}$/),
          /** 在爱发电买一份这个方案，等于几个月 */
          monthsPerUnit: z.number().int().min(1).max(36),
        })
        .optional(),
    })
    .default({}),
}).refine((s) => s.months % (s.channels.afdian?.monthsPerUnit ?? 1) === 0);

const afdianSchema = z.object({
  /** 爱发电开发者页面里的 user_id */
  userId: z.string().trim().max(128).default(''),
  /** 加密保存 */
  token: z.string().trim().max(256).default(''),
  /** 通知地址里的随机密钥，保存时自动生成，加密保存 */
  noticeKey: z.string().max(256).default(''),
});

const tierSchema = aiAllowanceSchema.extend({
  /** 权益记录里的 product。卖出后不能改，否则买过的人会回到免费版 */
  code,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300),
  limits: userLimitsObjectSchema,
  highlights: z.array(z.string().trim().max(120)).max(12),
  skus: z.array(skuSchema).max(12),
});

const unique = (list: { code: string }[]) => new Set(list.map((x) => x.code)).size === list.length;

export const billingSettingsSchema = z.object({
  /** 关闭时所有人按免费版计算 */
  enabled: z.boolean(),
  free: aiAllowanceSchema,
  /** 关闭时只有管理员看得到购买按钮，用来先试一笔 */
  salesOpen: z.boolean().default(false),
  channels: z.object({ afdian: afdianSchema.default(afdianSchema.parse({})) }).default({ afdian: afdianSchema.parse({}) }),
  /** 到期后几天内，数量上限仍按付费版；过后超出免费数量的机器人会暂停 */
  graceDays: z.number().int().min(0).max(60).default(7),
  /** 从什么时候开始向 OneAd、OneTrack 报告付款和退款；没有开启时为 null */
  reports: z
    .object({ onead: z.number().int().nullable().default(null), onetrack: z.number().int().nullable().default(null) })
    .default({ onead: null, onetrack: null }),
  /** 条款页面上的联系方式 */
  contact: z.string().trim().max(200).default(''),
  tiers: z.array(tierSchema).min(1).max(10).refine(unique),
}).refine((s) => unique(s.tiers.flatMap((t) => t.skus)));

export type BillingSettings = z.infer<typeof billingSettingsSchema>;
export type BillingTier = z.infer<typeof tierSchema>;
export type BillingSku = z.infer<typeof skuSchema>;

const DEFAULT_CREDIT_USD_MICROS = 1_200_000;

const DEFAULT_SKUS: BillingSku[] = [
  { code: 'pro-1m', months: 1, priceCents: 2900, currency: 'CNY', onSale: true, channels: {} },
  { code: 'pro-3m', months: 3, priceCents: 7900, currency: 'CNY', onSale: true, channels: {} },
  { code: 'pro-12m', months: 12, priceCents: 29000, currency: 'CNY', onSale: true, channels: {} },
];

export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  enabled: false,
  salesOpen: false,
  graceDays: 7,
  reports: { onead: null, onetrack: null },
  contact: '',
  channels: { afdian: { userId: '', token: '', noticeKey: '' } },
  free: { monthlyTokens: 0, monthlyCreditUsdMicros: 0, allowManagedModels: false },
  tiers: [
    {
      code: 'pro',
      name: 'Pro',
      description: '',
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
      monthlyTokens: 0,
      monthlyCreditUsdMicros: DEFAULT_CREDIT_USD_MICROS,
      allowManagedModels: true,
      highlights: [],
      skus: DEFAULT_SKUS,
    },
  ],
};

/** 与平台设置同表，各占一行 */
export const BILLING_SETTINGS_ID = 'billing';
/** 收费改由本站处理之前的设置，只读，退回旧版时还能用 */
const LEGACY_ID = 'accesshub';

const legacySchema = z.object({
  enabled: z.boolean().default(false),
  product: z.string().trim().default(''),
  limits: userLimitsObjectSchema,
  freeMonthlyTokens: monthlyTokens.default(0),
  paidMonthlyTokens: monthlyTokens.default(0),
  freeMonthlyCreditUsdMicros: creditMicros.default(0),
  paidMonthlyCreditUsdMicros: creditMicros.default(0),
  freeAllowManagedModels: z.boolean().default(false),
  paidAllowManagedModels: z.boolean().default(true),
  tiers: z
    .array(
      z.object({
        code,
        name: z.string(),
        description: z.string().default(''),
        product: z.string().trim().default(''),
        monthlyTokens: monthlyTokens.default(0),
        monthlyCreditUsdMicros: creditMicros.default(0),
        allowManagedModels: z.boolean().default(true),
        limits: userLimitsObjectSchema,
        highlights: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

/** 沿用旧设置的上限和 AI 额度。旧的商品标识就是档位代码，以前的购买仍然有效 */
function fromLegacy(raw: unknown): BillingSettings {
  const old = legacySchema.parse(raw);
  const [base] = DEFAULT_BILLING_SETTINGS.tiers;
  const single: BillingTier = {
    ...base,
    code: old.product || base.code,
    limits: old.limits,
    monthlyTokens: old.paidMonthlyTokens,
    // 以前没有开放内置 AI 的，费用上限用新的默认值
    monthlyCreditUsdMicros:
      old.paidMonthlyTokens === 0 && old.paidMonthlyCreditUsdMicros === 0
        ? base.monthlyCreditUsdMicros
        : old.paidMonthlyCreditUsdMicros,
    allowManagedModels: old.paidAllowManagedModels,
  };
  const listed = old.tiers.map(({ product, ...t }): BillingTier => ({ ...t, code: product || t.code, skus: [] }));
  // 旧版同时认单档的商品标识，它也是设置页里能改的那一档，放在最前面
  const all = old.product || listed.length === 0 ? [single, ...listed] : listed;
  // 旧版允许几档用同一个商品标识，生效的是 token 最多的一档
  const tiers = all
    .filter((t) => !all.some((o) => o.code === t.code && (o.monthlyTokens > t.monthlyTokens || (o.monthlyTokens === t.monthlyTokens && all.indexOf(o) < all.indexOf(t)))))
    .slice(0, 10);
  return billingSettingsSchema.parse({
    enabled: old.enabled,
    free: {
      monthlyTokens: old.freeMonthlyTokens,
      monthlyCreditUsdMicros: old.freeMonthlyCreditUsdMicros,
      allowManagedModels: old.freeAllowManagedModels,
    },
    tiers,
  });
}

/** 只加密渠道的令牌和密钥 */
export function mapBillingSecrets(settings: BillingSettings, fn: (value: string, context: string) => string): BillingSettings {
  const { afdian } = settings.channels;
  const apply = (key: 'token' | 'noticeKey') => afdian[key] && fn(afdian[key], `billing_settings:afdian:${key}`);
  return { ...settings, channels: { afdian: { ...afdian, token: apply('token'), noticeKey: apply('noticeKey') } } };
}

/** 换了加密密钥后解不开的令牌按没有填写处理，管理员可以重新填 */
function openOrEmpty(value: string, context: string): string {
  try {
    return openString(value, context);
  } catch (error) {
    console.error(`[billing] ${context} 无法解密，请重新填写`, error);
    return '';
  }
}

let cache: { at: number; value: BillingSettings } | null = null;
const CACHE_MS = 5000;

export async function getBillingSettings(): Promise<BillingSettings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  return readBillingSettings();
}

/** 不经过缓存。修改设置前用它，避免用到别的实例改之前的内容 */
export async function readBillingSettings(): Promise<BillingSettings> {
  const rows = await db.query<{ id: string; settings_json: string }>(
    'SELECT id, settings_json FROM platform_settings WHERE id IN (?, ?)',
    [BILLING_SETTINGS_ID, LEGACY_ID],
  );
  const stored = (id: string) => rows.find((r) => r.id === id)?.settings_json;
  const current = stored(BILLING_SETTINGS_ID);
  const legacy = stored(LEGACY_ID);
  const value = current
    ? mapBillingSecrets(billingSettingsSchema.parse(JSON.parse(current)), openOrEmpty)
    : legacy
      ? fromLegacy(JSON.parse(legacy))
      : DEFAULT_BILLING_SETTINGS;
  cache = { at: Date.now(), value };
  return value;
}

/** 保存到 platform_settings 里单独的一行 */
export async function writeSettingsRow(id: string, value: unknown): Promise<void> {
  await db.execute(
    getSqlDialect() === 'mysql'
      ? `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json), updated_at = VALUES(updated_at)`
      : `INSERT INTO platform_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    [id, JSON.stringify(value), new Date().toISOString()],
  );
}

export async function saveBillingSettings(settings: BillingSettings): Promise<void> {
  const next = billingSettingsSchema.parse(settings);
  const { afdian } = next.channels;
  if (afdian.userId && !afdian.noticeKey) afdian.noticeKey = randomBytes(24).toString('hex');
  await writeSettingsRow(BILLING_SETTINGS_ID, mapBillingSecrets(next, sealString));
  cache = null;
}

/**
 * 卖出过的档位和规格只能下架，不能删掉或改代码，否则买过的人会失去权益。
 * 返回第一个不能删的代码。
 */
export async function findRemovedSoldCode(current: BillingSettings, next: BillingSettings): Promise<string | null> {
  const removed = (pick: (s: BillingSettings) => { code: string }[]) => {
    const kept = new Set(pick(next).map((x) => x.code));
    return pick(current).map((x) => x.code).filter((c) => !kept.has(c));
  };
  const has = async (sql: string, value: string) => Boolean(await db.queryOne(sql, [value]));
  for (const c of removed((s) => s.tiers)) {
    if (
      (await has('SELECT 1 AS x FROM accesshub_purchases WHERE product = ? LIMIT 1', c)) ||
      (await has('SELECT 1 AS x FROM billing_orders WHERE plan_code = ? LIMIT 1', c))
    ) {
      return c;
    }
  }
  for (const c of removed((s) => s.tiers.flatMap((t) => t.skus))) {
    if (await has('SELECT 1 AS x FROM billing_orders WHERE sku_code = ? LIMIT 1', c)) return c;
  }
  return null;
}
