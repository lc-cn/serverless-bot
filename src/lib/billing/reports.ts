import { sendOneTrackEvent } from '@/lib/analytics/onetrack';
import { sendOneAdPurchase } from '@/lib/affiliate/postback';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { getBillingSettings } from './billing-settings';
import { getOrder, MANUAL_CHANNEL, toOrder, type Order } from './orders/store';

export type ReportTarget = 'onead' | 'onetrack';

/**
 * 发送的结果。sent 已收到；retry 过会儿再发；attention 要管理员处理；
 * unknown 不知道对方收到没有，再发可能记两次
 */
export interface ReportResult {
  state: 'sent' | 'retry' | 'attention' | 'unknown';
  result: string;
}

const PER_RUN = 20;
const MAX_ATTEMPTS = 10;
const MINUTE_MS = 60_000;
/** 发送中超过这么久，说明发到一半进程断了 */
const SENDING_MS = 5 * MINUTE_MS;
const backoff = (attempts: number) => Math.min(24 * 60, 2 ** attempts) * MINUTE_MS;
const UNKNOWN = 'unknown';

async function add(id: string, orderId: string, target: ReportTarget, payload: Record<string, unknown>): Promise<void> {
  const now = Date.now();
  await db.execute(
    `${getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE'} INTO billing_deliveries (id, order_id, target, payload, status, attempts, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    [id, orderId, target, JSON.stringify(payload), now, now],
  );
}

/** 这个买家更早有没有付过款。赠送的不算 */
async function isFirstOrder(order: Order): Promise<boolean> {
  const earlier = await db.queryOne(
    `SELECT id FROM billing_orders WHERE subject = ? AND channel <> ? AND status IN ('paid', 'refunded')
       AND (paid_at < ? OR (paid_at = ? AND id < ?)) LIMIT 1`,
    [order.subject, MANUAL_CHANNEL, order.paidAt, order.paidAt, order.id],
  );
  if (earlier) return false;
  // 更早的付款可能后来才核对到，这时已经有一笔报成第一次了
  const reported = await db.queryOne(
    `SELECT d.id FROM billing_deliveries d JOIN billing_orders o ON o.id = d.order_id
     WHERE d.target = 'onetrack' AND o.subject = ? AND d.payload LIKE '%"is_first_purchase":true%' LIMIT 1`,
    [order.subject],
  );
  return reported === null;
}

/** 从订单里找出还没有登记的。编号固定，重复执行或中途断开都不会多登记 */
async function collect({ onead, onetrack }: { onead: number | null; onetrack: number | null }): Promise<void> {
  const unreported = (condition: string, args: unknown[]) =>
    db.query(
      `SELECT o.* FROM billing_orders o WHERE o.channel <> ? AND o.subject IS NOT NULL AND ${condition} ORDER BY o.paid_at LIMIT 100`,
      [MANUAL_CHANNEL, ...args],
    );
  if (onead !== null) {
    const rows = await unreported(
      `(o.status = 'paid' OR (o.status = 'refunded' AND o.refunded_cents < o.paid_cents)) AND o.affiliate_click_id IS NOT NULL AND o.paid_at >= ?
       AND NOT EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat("'onead:purchase:'", 'o.subject')})
       AND NOT EXISTS (SELECT 1 FROM billing_orders e WHERE e.subject = o.subject AND e.channel <> ? AND e.status IN ('paid', 'refunded')
                         AND (e.paid_at < o.paid_at OR (e.paid_at = o.paid_at AND e.id < o.id)))`,
      [onead, MANUAL_CHANNEL],
    );
    for (const row of rows) {
      const order = toOrder(row);
      await add(`onead:purchase:${order.subject}`, order.id, 'onead', {
        click_id: order.affiliateClickId,
        event: 'purchase',
        user_id: order.subject,
        amount: order.paidCents,
        meta: { order_id: order.id },
      });
    }
  }
  if (onetrack !== null) {
    const missing = (event: string) => `NOT EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat(`'onetrack:${event}:'`, 'o.id')})`;
    for (const row of await unreported(`o.status IN ('paid', 'refunded') AND o.paid_at >= ? AND ${missing('order_paid')}`, [onetrack])) {
      const order = toOrder(row);
      await add(`onetrack:order_paid:${order.id}`, order.id, 'onetrack', {
        event: 'order_paid',
        at: order.paidAt,
        properties: {
          order_id: order.id,
          plan_id: order.planCode,
          currency: order.currency,
          amount_cents: order.paidCents ?? 0,
          months: order.months,
          is_first_purchase: await isFirstOrder(order),
          has_affiliate: order.affiliateClickId !== null,
        },
      });
    }
    // 没报过付款的（开启上报以前买的），退款也不报，否则净收入会是负的
    const paidReported = `EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat("'onetrack:order_paid:'", 'o.id')})`;
    for (const row of await unreported(`o.status = 'refunded' AND ${paidReported} AND ${missing('order_refunded')}`, [])) {
      const order = toOrder(row);
      await add(`onetrack:order_refunded:${order.id}`, order.id, 'onetrack', {
        event: 'order_refunded',
        at: order.refundedAt,
        properties: {
          order_id: order.id,
          plan_id: order.planCode,
          currency: order.currency,
          amount_cents: order.refundedCents ?? 0,
          is_full_refund: isFullRefund(order),
        },
      });
    }
  }
}

const concat = (a: string, b: string) => (getSqlDialect() === 'mysql' ? `CONCAT(${a}, ${b})` : `${a} || ${b}`);
const isFullRefund = (order: Order) => (order.refundedCents ?? 0) >= (order.paidCents ?? 0);

async function send(target: ReportTarget, orderId: string, payload: Record<string, unknown>): Promise<ReportResult> {
  const order = await getOrder(orderId);
  if (target === 'onead') {
    // 还没发出就全额退款了，不用再奖励
    if (order?.status === 'refunded' && isFullRefund(order)) return { state: 'sent', result: 'cancelled' };
    return sendOneAdPurchase(payload);
  }
  return sendOneTrackEvent({ ...(payload as Omit<Parameters<typeof sendOneTrackEvent>[0], 'userId'>), userId: order?.userId });
}

const configured: Record<ReportTarget, () => boolean> = {
  onead: () => Boolean(process.env.ONEAD_POSTBACK_SECRET?.trim()),
  onetrack: () => Boolean(process.env.ONETRACK_WRITE_KEY?.trim()),
};
/** 服务器上有没有配置密钥 */
export const reportsReady = () => ({ onead: configured.onead(), onetrack: configured.onetrack() });

/** 登记并发送付款和退款。由定时任务调用，不影响到账 */
export async function sendReports(): Promise<void> {
  const { reports } = await getBillingSettings();
  const targets = (['onead', 'onetrack'] as const).filter((t) => reports[t] !== null && configured[t]());
  if (targets.length === 0) return;
  await collect({ onead: targets.includes('onead') ? reports.onead : null, onetrack: targets.includes('onetrack') ? reports.onetrack : null });

  const now = Date.now();
  // 发到一半断开的：OneAd 不会给同一个人奖励两次，可以再发；OneTrack 不去重，不再发
  await db.execute("UPDATE billing_deliveries SET status = 'pending' WHERE status = 'sending' AND target = 'onead' AND next_attempt_at < ?", [now]);
  await db.execute(`UPDATE billing_deliveries SET status = 'attention', result = '${UNKNOWN}' WHERE status = 'sending' AND target = 'onetrack' AND next_attempt_at < ?`, [now]);

  const due = await db.query<{ id: string; order_id: string; target: ReportTarget; payload: string; attempts: number }>(
    `SELECT id, order_id, target, payload, attempts FROM billing_deliveries
     WHERE status = 'pending' AND next_attempt_at <= ? AND target IN (${targets.map(() => '?').join(', ')}) ORDER BY next_attempt_at LIMIT ${PER_RUN}`,
    [now, ...targets],
  );
  for (const row of due) {
    // 先占下再发，几个进程同时执行时只发一次。别人刚发过又放回去的，次数已经变了
    const claimed = await db.execute(
      "UPDATE billing_deliveries SET status = 'sending', attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND status = 'pending' AND attempts = ?",
      [Date.now() + SENDING_MS, row.id, row.attempts],
    );
    if (claimed.changes === 0) continue;
    const attempts = Number(row.attempts) + 1;
    const { state, result } = await send(row.target, row.order_id, JSON.parse(row.payload));
    const status = state === 'sent' ? 'done' : state === 'retry' && attempts < MAX_ATTEMPTS ? 'pending' : 'attention';
    await db.execute("UPDATE billing_deliveries SET status = ?, result = ?, next_attempt_at = ? WHERE id = ? AND status = 'sending'", [
      status,
      state === 'unknown' ? UNKNOWN : result.slice(0, 500),
      Date.now() + backoff(attempts),
      row.id,
    ]);
    if (status === 'attention') console.warn('[billing] 上报没有成功，需要管理员处理', { target: row.target, orderId: row.order_id, result });
  }
}

export interface FailedReport {
  id: string;
  target: ReportTarget;
  orderId: string;
  result: string;
  /** 不知道对方收到没有的不能再发 */
  canRetry: boolean;
  at: number;
}

/** 要管理员处理的 */
export async function listFailedReports(): Promise<FailedReport[]> {
  const rows = await db.query<{ id: string; order_id: string; target: ReportTarget; result: string | null; created_at: number }>(
    // 不能再发的只是告诉管理员，一周后不再显示
    `SELECT id, order_id, target, result, created_at FROM billing_deliveries
     WHERE status = 'attention' AND (result IS NULL OR result <> '${UNKNOWN}' OR created_at > ?)
     ORDER BY CASE WHEN result = '${UNKNOWN}' THEN 1 ELSE 0 END, created_at DESC LIMIT 50`,
    [Date.now() - 7 * 24 * 60 * MINUTE_MS],
  );
  return rows.map((r) => ({ id: r.id, target: r.target, orderId: r.order_id, result: r.result ?? '', canRetry: r.result !== UNKNOWN, at: Number(r.created_at) }));
}

/** 管理员改好以后重新发送，下一分钟发出 */
export async function retryReport(id: string): Promise<boolean> {
  const { changes } = await db.execute(
    `UPDATE billing_deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ? AND status = 'attention' AND (result IS NULL OR result <> '${UNKNOWN}')`,
    [Date.now(), id],
  );
  return changes > 0;
}

/**
 * 这些订单里，哪些给推荐人报过奖励。退款后要到 OneAd 拒绝。
 * 发过不止一次的，前面那次可能超时但对方已经记下，也算
 */
export async function findRewarded(orderIds: string[]): Promise<Set<string>> {
  if (orderIds.length === 0) return new Set();
  const rows = await db.query<{ order_id: string; status: string; result: string | null; attempts: number }>(
    `SELECT order_id, status, result, attempts FROM billing_deliveries WHERE target = 'onead' AND order_id IN (${orderIds.map(() => '?').join(', ')})`,
    orderIds,
  );
  const maybe = (r: (typeof rows)[number]) => {
    if (r.status === 'sending' || Number(r.attempts) > 1) return true;
    // 只发过一次：等着再发的是没收到回复，其余看对方怎么答
    return Number(r.attempts) === 1 && (r.status === 'pending' || r.result === 'pending' || r.result === 'rewarded');
  };
  return new Set(rows.filter(maybe).map((r) => r.order_id));
}
