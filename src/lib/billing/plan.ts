import { getAuthSettings } from '@/lib/auth/auth-settings';
import { db } from '@/lib/data-layer';
import { listOAuthAccountsForUser } from '@/lib/persistence/data';
import { getPlatformSettings } from '@/lib/platform-settings';
import { USER_LIMIT_KEYS, type UserLimits } from '@/lib/security/user-limit-keys';
import { staleCache } from '@/lib/shared/stale-cache';
import { getAccessHubSettings, type SubscriptionTier } from './accesshub-settings';

export interface PurchasePeriod {
  completedAt: number;
  months: number;
}

export interface UserActivePlan {
  paid: boolean;
  tierCode: string;
  tierName: string;
  product: string | null;
  expiresAt: number | null;
  limits: UserLimits;
  /** 每月最多使用多少内置 AI token，0 表示不能使用 */
  monthlyTokens: number;
  /** 另外按费用限制，0 表示只按 token 限制 */
  monthlyCreditUsdMicros: number;
  allowManagedModels: boolean;
}

/** 按 UTC 加自然月；目标月份没有这一天时取月末 */
function addMonths(from: number, months: number): number {
  const date = new Date(from);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

/** 到期前续费接在原到期时间后面，到期后购买从购买时算起 */
export function planExpiresAt(purchases: PurchasePeriod[]): number | null {
  let start = 0;
  let months = 0;
  let expiresAt: number | null = null;
  for (const p of [...purchases].sort((a, b) => a.completedAt - b.completedAt)) {
    if (expiresAt === null || p.completedAt > expiresAt) {
      start = p.completedAt;
      months = 0;
    }
    months += p.months;
    // 从起点累加，避免月末的日期逐次变小
    expiresAt = addMonths(start, months);
  }
  return expiresAt;
}

const cache = new Map<string, { at: number; rows: Array<{ product: string; months: number; completedAt: number }> }>();
const CACHE_MS = 10_000;

export function clearPlanCache(): void {
  cache.clear();
  rateLimits.clear();
}

async function getUserValidPurchaseRows(
  userId: string,
): Promise<Array<{ product: string; months: number; completedAt: number }>> {
  const cached = cache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;

  const issuer = (await getAuthSettings()).providers.profilehub.baseUrl?.trim().replace(/\/+$/, '');
  const subjects = (await listOAuthAccountsForUser(userId))
    .filter((a) => a.provider === 'profilehub')
    .map((a) => a.providerAccountId);
  const raw =
    issuer && subjects.length > 0
      ? await db.query<{ product: string; months: number; completed_at: number }>(
          `SELECT product, months, completed_at FROM accesshub_purchases
           WHERE issuer = ? AND subject IN (${subjects.map(() => '?').join(', ')})
             AND completed_at IS NOT NULL AND revoked_at IS NULL`,
          [issuer, ...subjects]
        )
      : [];
  const rows = raw.map((r) => ({
    product: r.product,
    months: Number(r.months),
    completedAt: Number(r.completed_at),
  }));
  if (cache.size >= 1000) cache.clear();
  cache.set(userId, { at: Date.now(), rows });
  return rows;
}

/** 逐项取较高的上限，0 表示不限。付费后不会比免费版少 */
function higherLimits(a: UserLimits, b: UserLimits): UserLimits {
  return Object.fromEntries(
    USER_LIMIT_KEYS.map((k) => [k, a[k] === 0 || b[k] === 0 ? 0 : Math.max(a[k], b[k])])
  ) as UserLimits;
}

type AiAllowance = Pick<UserActivePlan, 'monthlyTokens' | 'monthlyCreditUsdMicros' | 'allowManagedModels'>;

/** 付费版的内置 AI 额度；没有免费版多时按免费版计算 */
function higherAi(paid: AiAllowance, free: AiAllowance): AiAllowance {
  const { monthlyTokens, monthlyCreditUsdMicros, allowManagedModels } =
    paid.allowManagedModels && paid.monthlyTokens > 0 && paid.monthlyTokens >= free.monthlyTokens ? paid : free;
  return { monthlyTokens, monthlyCreditUsdMicros, allowManagedModels };
}

/** 用户付费版的到期时间，可能已经过去；没有购买过时返回 null */
export async function getPlanExpiresAt(userId: string): Promise<number | null> {
  const settings = await getAccessHubSettings();
  const rows = await getUserValidPurchaseRows(userId);

  const products = new Set<string>();
  if (settings.product) products.add(settings.product);
  for (const tier of settings.tiers ?? []) {
    if (tier.product) products.add(tier.product);
  }

  let latest: number | null = null;
  for (const product of products) {
    const exp = planExpiresAt(rows.filter((r) => r.product === product));
    if (exp !== null && (latest === null || exp > latest)) {
      latest = exp;
    }
  }
  return latest;
}

/** 获取用户当前生效的完整订阅套餐（支持单档与多档 AccessHub 商品）。读取失败时抛错 */
export async function getUserActivePlan(userId: string): Promise<UserActivePlan> {
  const [settings, freeLimits] = await Promise.all([getAccessHubSettings(), getPlatformSettings()]);
  const freePlan: UserActivePlan = {
    paid: false,
    tierCode: 'free',
    tierName: 'Free',
    product: null,
    expiresAt: null,
    limits: freeLimits,
    monthlyTokens: settings.freeAllowManagedModels ? (settings.freeMonthlyTokens ?? 0) : 0,
    monthlyCreditUsdMicros: settings.freeMonthlyCreditUsdMicros ?? 0,
    allowManagedModels: settings.freeAllowManagedModels ?? false,
  };

  if (!settings.enabled) return freePlan;

  const rows = await getUserValidPurchaseRows(userId);
  const now = Date.now();

  // 1. 若配置了多档套餐，按每月 token 从多到少匹配当前有效的付费档
  const activeTiers: Array<{ tier: SubscriptionTier; expiresAt: number }> = [];
  for (const tier of settings.tiers ?? []) {
    if (!tier.product) continue;
    const exp = planExpiresAt(rows.filter((r) => r.product === tier.product));
    if (exp !== null && exp > now) {
      activeTiers.push({ tier, expiresAt: exp });
    }
  }

  if (activeTiers.length > 0) {
    activeTiers.sort((a, b) => b.tier.monthlyTokens - a.tier.monthlyTokens);
    const best = activeTiers[0];
    return {
      paid: true,
      tierCode: best.tier.code,
      tierName: best.tier.name,
      product: best.tier.product,
      expiresAt: best.expiresAt,
      limits: higherLimits(best.tier.limits, freeLimits),
      ...higherAi(best.tier, freePlan),
    };
  }

  // 2. 兼容原有的单档 product 配置
  if (settings.product) {
    const exp = planExpiresAt(rows.filter((r) => r.product === settings.product));
    if (exp !== null && exp > now) {
      return {
        paid: true,
        tierCode: 'pro',
        tierName: 'Pro',
        product: settings.product,
        expiresAt: exp,
        limits: higherLimits(settings.limits, freeLimits),
        ...higherAi(
          {
            monthlyTokens: settings.paidMonthlyTokens ?? 0,
            monthlyCreditUsdMicros: settings.paidMonthlyCreditUsdMicros ?? 0,
            allowManagedModels: settings.paidAllowManagedModels ?? true,
          },
          freePlan,
        ),
      };
    }
    return { ...freePlan, expiresAt: exp };
  }

  return freePlan;
}

/** 付费版有效时返回它的上限，否则返回 null，由调用方使用免费版的上限 */
export const getPaidLimits = (userId: string): Promise<UserLimits | null> => readPaidLimits(userId).catch(asFree);

async function readPaidLimits(userId: string): Promise<UserLimits | null> {
  const plan = await getUserActivePlan(userId);
  return plan.paid ? plan.limits : null;
}

const asFree = (error: unknown) => {
  console.error('[plan] 读取套餐失败，按免费版处理', error);
  return null;
};

const rateLimits = staleCache('paid-rate-limits', readPaidLimits, { freshMs: 10_000, staleMs: 10 * 60_000 });

/** 只用来算每分钟的次数：每条消息都要查，刚买或刚到期时晚几分钟换也没关系 */
export const getPaidRateLimits = (userId: string): Promise<UserLimits | null> => rateLimits.get(userId).catch(asFree);
