import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { clearPlanCache } from './plan';

/** 本站写入的权益记录的 issuer。固定不变，OneID 换地址后仍然有效 */
export const GRANT_ISSUER = 'oneid';

export interface Grant {
  grantId: string;
  /** 买家在 OneID 的用户编号 */
  subject: string;
  /** 套餐档位的代码 */
  product: string;
  months: number;
  completedAt: number;
}

/**
 * 保存一份权益，可以重复执行。开通和撤销各写一列，先后顺序不影响结果，撤销过的不再生效。
 */
export async function writeGrant(grant: Grant, revokedAt: number | null = null): Promise<void> {
  const insert = `INSERT INTO accesshub_purchases
    (grant_id, issuer, subject, product, months, completed_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?)`;
  await db.execute(
    getSqlDialect() === 'mysql'
      ? `${insert} ON DUPLICATE KEY UPDATE
           completed_at = COALESCE(completed_at, VALUES(completed_at)),
           revoked_at = COALESCE(revoked_at, VALUES(revoked_at))`
      : `${insert} ON CONFLICT(grant_id) DO UPDATE SET
           completed_at = COALESCE(accesshub_purchases.completed_at, excluded.completed_at),
           revoked_at = COALESCE(accesshub_purchases.revoked_at, excluded.revoked_at)`,
    [grant.grantId, GRANT_ISSUER, grant.subject, grant.product, grant.months, grant.completedAt, revokedAt],
  );
  clearPlanCache();
}
