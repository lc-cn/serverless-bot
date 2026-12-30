import { sendOneTrackEvent } from '@/lib/analytics/onetrack';
import { sendOneAdConversion, sendOneAdReverse, UNREWARDED } from '@/lib/affiliate/postback';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { getBillingSettings } from './billing-settings';
import type { ReportResult } from './report-result';
import { getOrder, MANUAL_CHANNEL, toOrder, type Order } from './orders/store';

export type ReportTarget = 'onead' | 'onetrack';

const PER_RUN = 20;
const MAX_ATTEMPTS = 10;
const MINUTE_MS = 60_000;
/** 发送中超过这么久，说明发到一半进程断了 */
const SENDING_MS = 5 * MINUTE_MS;
const backoff = (attempts: number) => Math.min(24 * 60, 2 ** attempts) * MINUTE_MS;
/** 对方还没准备好时，隔多久再试 */
const WAIT_MS = 60 * MINUTE_MS;
/** 还没发过就取消了，或者管理员决定不再发送 */
const CANCELLED = 'cancelled';

const signupId = (subject: string) => `onead:signup:${subject}`;
const purchaseId = (subject: string) => `onead:purchase:${subject}`;
const refundId = (orderId: string) => `${orderId}:refund`;
const reverseId = (orderId: string) => `onead:reverse:${refundId(orderId)}`;
/** 时间统一用 Unix 秒 */
const seconds = (ms: number | null) => Math.floor((ms ?? Date.now()) / 1000);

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

/** 实际付款的时间。人工开通的订单，paidAt 是开通时间，原来的在处理记录里 */
async function paidTime(order: Order): Promise<number | null> {
  const review = await db.queryOne<{ payload: string }>(
    "SELECT payload FROM billing_events WHERE order_id = ? AND type = 'order.reviewed' ORDER BY created_at LIMIT 1",
    [order.id],
  );
  const paidAt: unknown = review && JSON.parse(review.payload).paidAt;
  return typeof paidAt === 'number' ? paidAt : order.paidAt;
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
      await add(purchaseId(order.subject!), order.id, 'onead', {
        click_id: order.affiliateClickId,
        event: 'purchase',
        user_id: order.subject,
        amount: order.paidCents,
        order_id: order.id,
        currency: order.currency,
        occurred_at: seconds(await paidTime(order)),
      });
    }
  }
  if (onead !== null) {
    // 购买有了结果才撤销。没报过的、没发就取消的不用撤销
    const rows = await unreported(
      `o.status = 'refunded' AND o.refunded_cents > 0
       AND EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat("'onead:purchase:'", 'o.subject')} AND d.order_id = o.id AND d.status = 'done' AND d.result <> '${CANCELLED}')
       AND NOT EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat(concat("'onead:reverse:'", 'o.id'), "':refund'")})`,
      [],
    );
    for (const row of rows) {
      const order = toOrder(row);
      await add(reverseId(order.id), order.id, 'onead', {
        event: 'purchase',
        order_id: order.id,
        refund_id: refundId(order.id),
        refund_amount: order.refundedCents,
        is_full_refund: isFullRefund(order),
        reason: 'refund',
      });
    }
  }
  if (onetrack !== null) {
    const missing = (event: string) => `NOT EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat(`'onetrack:${event}:'`, 'o.id')})`;
    for (const row of await unreported(`o.status IN ('paid', 'refunded') AND o.paid_at >= ? AND ${missing('order_paid')}`, [onetrack])) {
      const order = toOrder(row);
      await add(`onetrack:order_paid:${order.id}`, order.id, 'onetrack', {
        event: 'order_paid',
        eventId: `order_paid:${order.id}`,
        userId: order.userId,
        at: await paidTime(order),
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
    // 付款报成功了才报退款，否则净收入会是负的
    const paidReported = `EXISTS (SELECT 1 FROM billing_deliveries d WHERE d.id = ${concat("'onetrack:order_paid:'", 'o.id')} AND d.status = 'done' AND d.result <> '${CANCELLED}')`;
    for (const row of await unreported(`o.status = 'refunded' AND o.refunded_cents > 0 AND ${paidReported} AND ${missing('order_refunded')}`, [])) {
      const order = toOrder(row);
      // 付款后可能已经注销，订单上没有用户编号了，用报付款时的
      const payment = await db.queryOne<{ payload: string }>('SELECT payload FROM billing_deliveries WHERE id = ?', [`onetrack:order_paid:${order.id}`]);
      await add(`onetrack:order_refunded:${order.id}`, order.id, 'onetrack', {
        event: 'order_refunded',
        eventId: `order_refunded:${refundId(order.id)}`,
        userId: payment && JSON.parse(payment.payload).userId,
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

interface Delivery {
  id: string;
  order_id: string;
  target: ReportTarget;
  payload: string;
  attempts: number;
}

/** 内容在登记时就定好，重试时一个字都不变，对方才认得出是同一条 */
async function send(row: Delivery): Promise<ReportResult> {
  const payload = JSON.parse(row.payload);
  if (row.target === 'onetrack') return sendOneTrackEvent(payload);
  if (row.id === reverseId(row.order_id)) {
    const purchase = await db.queryOne<{ result: string | null }>(
      "SELECT result FROM billing_deliveries WHERE order_id = ? AND target = 'onead' AND id LIKE 'onead:purchase:%'",
      [row.order_id],
    );
    return sendOneAdReverse(payload, purchase?.result?.startsWith(UNREWARDED) ?? false);
  }
  // 还没发过就全额退款了，不用再奖励。发过但不知道结果的要先问出结果，再撤销。注册没有订单
  const order = row.order_id ? await getOrder(row.order_id) : null;
  if (Number(row.attempts) === 0 && order?.status === 'refunded' && isFullRefund(order)) return { state: 'sent', result: CANCELLED };
  return sendOneAdConversion(payload);
}

const configured: Record<ReportTarget, () => boolean> = {
  onead: () => Boolean(process.env.ONEAD_POSTBACK_SECRET?.trim()),
  onetrack: () => Boolean(process.env.ONETRACK_WRITE_KEY?.trim()),
};
/** 服务器上有没有配置密钥 */
export const reportsReady = () => ({ onead: configured.onead(), onetrack: configured.onetrack() });

/** 记下一个经推荐新注册的人，由定时任务发送。没有打开上报时返回 false */
export async function reportSignup(subject: string, clickId: string): Promise<boolean> {
  const { reports } = await getBillingSettings();
  if (reports.onead === null || !configured.onead()) return false;
  await add(signupId(subject), '', 'onead', { click_id: clickId, event: 'signup', user_id: subject });
  return true;
}

/** 登记并发送付款和退款。由定时任务调用，不影响到账 */
export async function sendReports(): Promise<void> {
  const { reports } = await getBillingSettings();
  const targets = (['onead', 'onetrack'] as const).filter((t) => reports[t] !== null && configured[t]());
  if (targets.length === 0) return;
  await collect({ onead: targets.includes('onead') ? reports.onead : null, onetrack: targets.includes('onetrack') ? reports.onetrack : null });

  const now = Date.now();
  // 发到一半断开的可以再发，两边都会去重
  await db.execute("UPDATE billing_deliveries SET status = 'pending' WHERE status = 'sending' AND next_attempt_at < ?", [now]);

  const due = await db.query<Delivery>(
    `SELECT id, order_id, target, payload, attempts FROM billing_deliveries
     WHERE status = 'pending' AND next_attempt_at <= ? AND target IN (${targets.map(() => '?').join(', ')}) ORDER BY next_attempt_at LIMIT ${PER_RUN}`,
    [now, ...targets],
  );
  for (const row of due) {
    // 先占下再发，几个进程同时执行时只发一次。别人刚发过又放回去的，次数已经变了
    const claimed = await db.execute(
      "UPDATE billing_deliveries SET status = 'sending', attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND status = 'pending' AND attempts = ? AND next_attempt_at <= ?",
      [Date.now() + SENDING_MS, row.id, row.attempts, now],
    );
    if (claimed.changes === 0) continue;
    const attempts = Number(row.attempts) + 1;
    const { state, result } = await send(row);
    const status = state === 'sent' ? 'done' : state === 'wait' || (state === 'retry' && attempts < MAX_ATTEMPTS) ? 'pending' : 'attention';
    await db.execute("UPDATE billing_deliveries SET status = ?, result = ?, attempts = ?, next_attempt_at = ? WHERE id = ? AND status = 'sending'", [
      status,
      result.slice(0, 500),
      state === 'wait' ? Number(row.attempts) : attempts,
      Date.now() + (state === 'wait' ? WAIT_MS : backoff(attempts)),
      row.id,
    ]);
    if (status === 'attention') console.warn('[billing] 上报没有成功，需要管理员处理', { target: row.target, orderId: row.order_id, result });
  }
}

export interface FailedReport {
  id: string;
  target: ReportTarget;
  kind: 'signup' | 'purchase' | 'reverse' | 'order_paid' | 'order_refunded';
  /** 注册没有订单，为空 */
  orderId: string;
  result: string;
  at: number;
}

/** 要管理员处理的 */
export async function listFailedReports(): Promise<FailedReport[]> {
  const rows = await db.query<{ id: string; order_id: string; target: ReportTarget; result: string | null; created_at: number }>(
    "SELECT id, order_id, target, result, created_at FROM billing_deliveries WHERE status = 'attention' ORDER BY created_at DESC LIMIT 50",
  );
  return rows.map((r) => ({ id: r.id, target: r.target, kind: r.id.split(':')[1] as FailedReport['kind'], orderId: r.order_id, result: r.result ?? '', at: Number(r.created_at) }));
}

/** 管理员改好以后重新发送，下一分钟发出。次数重新算，但仍然算发过：对方可能已经收到了 */
export async function retryReport(id: string): Promise<boolean> {
  const { changes } = await db.execute("UPDATE billing_deliveries SET status = 'pending', attempts = 1, next_attempt_at = ? WHERE id = ? AND status = 'attention'", [Date.now(), id]);
  return changes > 0;
}

/** 不再发送。对应的退款也不会再报 */
export async function dropReport(id: string): Promise<boolean> {
  const { changes } = await db.execute(`UPDATE billing_deliveries SET status = 'done', result = '${CANCELLED}' WHERE id = ? AND status = 'attention'`, [id]);
  return changes > 0;
}
