import { createHash } from 'node:crypto';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { listOAuthAccountsForUser } from '@/lib/persistence/data';

const SITE = '*';

export interface AiUsage {
  tokens: number;
  costUsdMicros: number;
}

/** 每月的上限；costUsdMicros 为 0 表示不按费用限制，tokens 总是生效 */
export interface AiUsageLimits {
  user: AiUsage;
  siteCostUsdMicros: number;
}

export interface UsageReservation extends AiUsage {
  subjects: string[];
  month: string;
}

/** 按 UTC 自然月计算 */
export function getCurrentBillingMonth(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

/**
 * 用量同时记在用户和他关联的 ProfileHub 账号上，任何一个到上限都不能再用，
 * 所以注销后重新注册不会得到新的额度。登录账号只存摘要。
 */
async function subjectsOf(userId: string): Promise<string[]> {
  const linked = (await listOAuthAccountsForUser(userId)).filter((a) => a.provider === 'profilehub');
  return [
    `user:${userId}`,
    ...linked.map((a) => `ph:${createHash('sha256').update(a.providerAccountId).digest('base64url')}`),
  ];
}

/** 在一条语句里判断并累加，并发请求也不会超过上限 */
async function add(subject: string, month: string, usage: AiUsage, limit: AiUsage): Promise<boolean> {
  await db.execute(
    `INSERT ${getSqlDialect() === 'mysql' ? 'IGNORE' : 'OR IGNORE'} INTO ai_usage_totals (subject, month) VALUES (?, ?)`,
    [subject, month]
  );
  const { changes } = await db.execute(
    `UPDATE ai_usage_totals SET tokens = tokens + ?, cost_usd_micros = cost_usd_micros + ?
     WHERE subject = ? AND month = ? AND tokens + ? <= ? AND cost_usd_micros + ? <= ?`,
    [
      usage.tokens,
      usage.costUsdMicros,
      subject,
      month,
      usage.tokens,
      limit.tokens,
      usage.costUsdMicros,
      limit.costUsdMicros || Number.MAX_SAFE_INTEGER,
    ]
  );
  return changes > 0;
}

/** 按实际用量改正占用的数量；actual 都为 0 表示全部退回 */
export async function settleUsage(reservation: UsageReservation, actual: AiUsage): Promise<void> {
  for (const subject of reservation.subjects) {
    await db.execute(
      'UPDATE ai_usage_totals SET tokens = tokens + ?, cost_usd_micros = cost_usd_micros + ? WHERE subject = ? AND month = ?',
      [
        actual.tokens - reservation.tokens,
        actual.costUsdMicros - reservation.costUsdMicros,
        subject,
        reservation.month,
      ]
    );
  }
}

/** 请求模型之前先占用最多可能用到的数量。不够时返回是谁的上限到了，已占用的会退回；数据库出错时抛错 */
export async function reserveUsage(
  userId: string,
  usage: AiUsage,
  limits: AiUsageLimits
): Promise<UsageReservation | 'user' | 'site'> {
  const month = getCurrentBillingMonth();
  const taken: UsageReservation = { ...usage, month, subjects: [] };
  const none = { tokens: 0, costUsdMicros: 0 };
  try {
    for (const subject of [...(await subjectsOf(userId)), SITE]) {
      const limit =
        subject === SITE
          ? { tokens: Number.MAX_SAFE_INTEGER, costUsdMicros: limits.siteCostUsdMicros }
          : limits.user;
      if (!(await add(subject, month, usage, limit))) {
        await settleUsage(taken, none);
        return subject === SITE ? 'site' : 'user';
      }
      taken.subjects.push(subject);
    }
  } catch (error) {
    await settleUsage(taken, none).catch(() => undefined);
    throw error;
  }
  return taken;
}

async function read(subjects: string[], month: string): Promise<AiUsage> {
  const rows = await db.query<{ tokens: number; cost: number }>(
    `SELECT tokens, cost_usd_micros AS cost FROM ai_usage_totals
     WHERE month = ? AND subject IN (${subjects.map(() => '?').join(', ')})`,
    [month, ...subjects]
  );
  return {
    tokens: Math.max(0, ...rows.map((r) => Number(r.tokens))),
    costUsdMicros: Math.max(0, ...rows.map((r) => Number(r.cost))),
  };
}

export async function getUserUsage(userId: string, month = getCurrentBillingMonth()): Promise<AiUsage> {
  return read(await subjectsOf(userId), month);
}

export async function getSiteUsage(month = getCurrentBillingMonth()): Promise<AiUsage> {
  return read([SITE], month);
}
