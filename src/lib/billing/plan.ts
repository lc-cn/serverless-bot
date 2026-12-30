import { getAuthSettings } from '@/lib/auth/auth-settings';
import { db } from '@/lib/data-layer';
import { listOAuthAccountsForUser } from '@/lib/persistence/data';
import { getPlatformSettings } from '@/lib/platform-settings';
import { USER_LIMIT_KEYS, type UserLimits } from '@/lib/security/user-limit-keys';
import { staleCache } from '@/lib/shared/stale-cache';
import { getBillingSettings } from './billing-settings';
import { GRANT_ISSUER } from './grants';

export interface PurchasePeriod {
  completedAt: number;
  months: number;
}

/** free 没买过；active 有效；grace 刚到期，数量上限还按付费版；expired 过了宽限期 */
export type PlanStage = 'free' | 'active' | 'grace' | 'expired';

export interface UserActivePlan {
  /** 付费版有效，宽限期不算 */
  paid: boolean;
  stage: PlanStage;
  /** 上限用的是哪一档，宽限期里是刚到期的那一档 */
  tierCode: string;
  tierName: string;
  expiresAt: number | null;
  /** 付费版什么时候结束的：到期，或者退款收回。还有效或没买过时为 null */
  endedAt: number | null;
  /** 过了这个时间，超出免费数量的机器人会暂停；没买过时为 null */
  graceEndsAt: number | null;
  limits: UserLimits;
  /** 每月最多使用多少内置 AI token，0 表示不能使用 */
  monthlyTokens: number;
  /** 另外按费用限制，0 表示只按 token 限制 */
  monthlyCreditUsdMicros: number;
  allowManagedModels: boolean;
}

const DAY_MS = 86_400_000;
const freePlanCode = 'free';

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

interface PurchaseRow extends PurchasePeriod {
  product: string;
  revokedAt: number | null;
}

const cache = new Map<string, { at: number; rows: PurchaseRow[] }>();
const CACHE_MS = 10_000;
/** 清空时加一：清空前开始的读取可能是旧的，不存 */
let version = 0;

export function clearPlanCache(): void {
  version++;
  cache.clear();
  rateLimits.clear();
}

async function getPurchaseRows(userId: string): Promise<PurchaseRow[]> {
  const cached = cache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
  const started = version;

  const issuer = (await getAuthSettings()).providers.profilehub.baseUrl?.trim().replace(/\/+$/, '');
  const subjects = (await listOAuthAccountsForUser(userId))
    .filter((a) => a.provider === 'profilehub')
    .map((a) => a.providerAccountId);
  const raw =
    subjects.length > 0
      ? await db.query<{ product: string; months: number; completed_at: number; revoked_at: number | null }>(
          `SELECT product, months, completed_at, revoked_at FROM accesshub_purchases
           WHERE issuer IN (?, ?) AND subject IN (${subjects.map(() => '?').join(', ')})
             AND completed_at IS NOT NULL`,
          // 以前由 AccessHub 写入的记录，issuer 是当时的 ProfileHub 地址
          [GRANT_ISSUER, issuer || GRANT_ISSUER, ...subjects]
        )
      : [];
  const rows = raw.map((r) => ({
    product: r.product,
    months: Number(r.months),
    completedAt: Number(r.completed_at),
    revokedAt: r.revoked_at === null ? null : Number(r.revoked_at),
  }));
  if (cache.size >= 1000) cache.clear();
  if (started === version) cache.set(userId, { at: Date.now(), rows });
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

/** 每个档位的到期时间，可能已经过去；没有买过的档位不在里面。退款收回的不算，只记最后一次收回的时间 */
async function tierExpiries(userId: string) {
  const [{ tiers }, all] = await Promise.all([getBillingSettings(), getPurchaseRows(userId)]);
  const rows = all.filter((r) => tiers.some((t) => t.code === r.product));
  const bought = tiers.flatMap((tier) => {
    const expiresAt = planExpiresAt(rows.filter((r) => r.product === tier.code && r.revokedAt === null));
    return expiresAt === null ? [] : [{ tier, expiresAt }];
  });
  // 到期以后才退款的，仍按原来的到期时间算，不重新给宽限期
  const planned = Math.max(...tiers.map((tier) => planExpiresAt(rows.filter((r) => r.product === tier.code)) ?? 0));
  const revokedAt = Math.min(planned, Math.max(...rows.map((r) => r.revokedAt ?? 0), 0));
  return { bought, revokedAt };
}

/** 到期前 7 天、1 天和结束后各提醒一次；现在不用提醒时返回 null */
export function reminderStage({ stage, expiresAt }: Pick<UserActivePlan, 'stage' | 'expiresAt'>, now = Date.now()): '7d' | '1d' | 'ended' | null {
  if (stage === 'grace') return 'ended';
  if (stage !== 'active' || expiresAt === null || expiresAt - now > 7 * DAY_MS) return null;
  return expiresAt - now > DAY_MS ? '7d' : '1d';
}

const latest = (list: { expiresAt: number }[]) => (list.length ? Math.max(...list.map((x) => x.expiresAt)) : null);

/** 用户付费版的到期时间，可能已经过去；没有购买过时返回 null */
export async function getPlanExpiresAt(userId: string): Promise<number | null> {
  return latest((await tierExpiries(userId)).bought);
}

/** 获取用户当前生效的套餐。读取失败时抛错 */
export async function getUserActivePlan(userId: string): Promise<UserActivePlan> {
  const [settings, freeLimits] = await Promise.all([getBillingSettings(), getPlatformSettings()]);
  const freePlan: UserActivePlan = {
    paid: false,
    stage: 'free',
    tierCode: freePlanCode,
    tierName: 'Free',
    expiresAt: null,
    endedAt: null,
    graceEndsAt: null,
    limits: freeLimits,
    monthlyTokens: settings.free.allowManagedModels ? settings.free.monthlyTokens : 0,
    monthlyCreditUsdMicros: settings.free.monthlyCreditUsdMicros,
    allowManagedModels: settings.free.allowManagedModels,
  };
  if (!settings.enabled) return freePlan;

  const { bought, revokedAt } = await tierExpiries(userId);
  const now = Date.now();
  const graceMs = settings.graceDays * DAY_MS;
  // 几档同时有效时用 token 最多的一档
  const bestAfter = (time: number) => bought.filter((x) => x.expiresAt > time).sort((a, b) => b.tier.monthlyTokens - a.tier.monthlyTokens)[0];
  const active = bestAfter(now);
  if (active) {
    return {
      paid: true,
      stage: 'active',
      tierCode: active.tier.code,
      tierName: active.tier.name,
      expiresAt: active.expiresAt,
      endedAt: null,
      graceEndsAt: active.expiresAt + graceMs,
      limits: higherLimits(active.tier.limits, freeLimits),
      ...higherAi(active.tier, freePlan),
    };
  }

  const expiresAt = latest(bought);
  // 全额退款后没有到期时间，从收回时算宽限期，免得机器人突然停掉
  const endedAt = Math.max(expiresAt ?? 0, revokedAt);
  if (endedAt === 0) return freePlan;
  const graceEndsAt = endedAt + graceMs;
  const stage = graceEndsAt > now ? 'grace' : 'expired';
  // 宽限期只保留上限，内置 AI 按免费版。退款收回的，上限也马上收回
  const recent = bestAfter(now - graceMs);
  if (!recent) return { ...freePlan, stage, expiresAt, endedAt, graceEndsAt };
  const { code, name, limits } = recent.tier;
  return { ...freePlan, stage, expiresAt, endedAt, graceEndsAt, tierCode: code, tierName: name, limits: higherLimits(limits, freeLimits) };
}

/** 付费版有效或在宽限期时返回它的上限，否则返回 null，由调用方使用免费版的上限 */
export const getPaidLimits = (userId: string): Promise<UserLimits | null> => readPaidLimits(userId).catch(asFree);

async function readPaidLimits(userId: string): Promise<UserLimits | null> {
  const plan = await getUserActivePlan(userId);
  return plan.tierCode === freePlanCode ? null : plan.limits;
}

const asFree = (error: unknown) => {
  console.error('[plan] 读取套餐失败，按免费版处理', error);
  return null;
};

const rateLimits = staleCache('paid-rate-limits', readPaidLimits, { freshMs: 10_000, staleMs: 10 * 60_000 });

/** 只用来算每分钟的次数：每条消息都要查，刚买或刚到期时晚几分钟换也没关系 */
export const getPaidRateLimits = (userId: string): Promise<UserLimits | null> => rateLimits.get(userId).catch(asFree);
