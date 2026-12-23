import { getAuthSettings } from '@/lib/auth/auth-settings';
import { db } from '@/lib/data-layer';
import { listOAuthAccountsForUser } from '@/lib/persistence/data';
import { getPlatformSettings } from '@/lib/platform-settings';
import { USER_LIMIT_KEYS, type UserLimits } from '@/lib/security/user-limit-keys';
import { getAccessHubSettings } from './accesshub-settings';

export interface PurchasePeriod {
  completedAt: number;
  months: number;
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

const cache = new Map<string, { at: number; expiresAt: number | null }>();
const CACHE_MS = 10_000;

export function clearPlanCache(): void {
  cache.clear();
}

/** 用户付费版的到期时间，可能已经过去；没有购买过时返回 null */
export async function getPlanExpiresAt(userId: string): Promise<number | null> {
  const cached = cache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.expiresAt;

  const { product } = await getAccessHubSettings();
  const issuer = (await getAuthSettings()).providers.profilehub.baseUrl?.trim().replace(/\/+$/, '');
  const subjects = (await listOAuthAccountsForUser(userId))
    .filter((a) => a.provider === 'profilehub')
    .map((a) => a.providerAccountId);
  const rows =
    issuer && subjects.length > 0
      ? await db.query<{ product: string; months: number; completed_at: number }>(
          `SELECT product, months, completed_at FROM accesshub_purchases
           WHERE issuer = ? AND subject IN (${subjects.map(() => '?').join(', ')})
             AND completed_at IS NOT NULL AND revoked_at IS NULL`,
          [issuer, ...subjects]
        )
      : [];
  const expiresAt = planExpiresAt(
    rows
      .filter((r) => r.product === product)
      .map((r) => ({ completedAt: Number(r.completed_at), months: Number(r.months) }))
  );
  if (cache.size >= 1000) cache.clear();
  cache.set(userId, { at: Date.now(), expiresAt });
  return expiresAt;
}

/** 逐项取较高的上限，0 表示不限。付费后不会比免费版少 */
function higherLimits(a: UserLimits, b: UserLimits): UserLimits {
  return Object.fromEntries(
    USER_LIMIT_KEYS.map((k) => [k, a[k] === 0 || b[k] === 0 ? 0 : Math.max(a[k], b[k])])
  ) as UserLimits;
}

/** 付费版有效时返回它的上限，否则返回 null，由调用方使用免费版的上限 */
export async function getPaidLimits(userId: string): Promise<UserLimits | null> {
  try {
    const settings = await getAccessHubSettings();
    if (!settings.enabled) return null;
    const expiresAt = await getPlanExpiresAt(userId);
    if (expiresAt === null || expiresAt <= Date.now()) return null;
    return higherLimits(settings.limits, await getPlatformSettings());
  } catch (error) {
    console.error('[plan] 读取套餐失败，按免费版处理', error);
    return null;
  }
}
