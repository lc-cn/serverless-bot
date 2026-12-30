import { generateId } from '@/lib/shared/utils';
import { db } from '@/lib/data-layer';
import { getBillingSettings } from '../billing-settings';
import { findRewarded } from '../reports';
import { completeGrant, orderGrant, revokeGrant } from './entitle';
import { getSubjects } from './buyer';
import { appendEvent, getEvent, getOrder, getOrderByTradeNo, insertOrder, isIgnored, MANUAL_CHANNEL, newReference, toOrder, type Order, type OrderStatus } from './store';

/** 可以直接告诉管理员的原因，对应翻译里的 orderErrors */
export class OrderError extends Error {
  constructor(readonly code: 'notFound' | 'userNotFound' | 'notLinked' | 'noTier' | 'notPaid' | 'badAmount' | 'badMonths' | 'notReview' | 'otherRefund' | 'giftChanged') {
    super(code);
  }
}

export interface OrderListItem extends Order {
  userName: string | null;
  userEmail: string | null;
  /** 部分退款后保留的月数 */
  keptMonths: number | null;
  /** 已经向 OneAd 报过推广奖励 */
  rewarded: boolean;
}

const PAGE = 50;

/** 新的在前。q 匹配订单编号、渠道订单号和用户的邮箱、名称 */
export async function listOrders({ q = '', status, page = 0 }: { q?: string; status?: OrderStatus; page?: number }): Promise<{ orders: OrderListItem[]; more: boolean }> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (status) {
    where.push('o.status = ?');
    args.push(status);
  }
  const text = q.trim();
  if (text) {
    const like = `%${text.replace(/[!%_]/g, '!$&')}%`;
    where.push(`(o.id = ? OR o.reference = ? OR o.trade_no = ? OR o.subject = ? OR u.email LIKE ? ESCAPE '!' OR u.name LIKE ? ESCAPE '!')`);
    args.push(text, text, text, text, like, like);
  }
  const rows = await db.query<Record<string, unknown>>(
    `SELECT o.*, u.name AS user_name, u.email AS user_email FROM billing_orders o LEFT JOIN users u ON u.id = o.user_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY o.created_at DESC, o.id DESC LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`,
    args,
  );
  const refunded = rows.filter((r) => r.status === 'refunded').map((r) => keptGrantId(String(r.id)));
  const kept = refunded.length
    ? await db.query<{ grant_id: string; months: number }>(
        `SELECT grant_id, months FROM accesshub_purchases WHERE grant_id IN (${refunded.map(() => '?').join(', ')})`,
        refunded,
      )
    : [];
  const keptMonths = new Map(kept.map((g) => [g.grant_id, Number(g.months)]));
  const rewarded = await findRewarded(rows.map((r) => String(r.id)));
  return {
    orders: rows.slice(0, PAGE).map((r) => ({
      ...toOrder(r),
      rewarded: rewarded.has(String(r.id)),
      keptMonths: keptMonths.get(keptGrantId(String(r.id))) ?? null,
      userName: (r.user_name as string | null) ?? null,
      userEmail: (r.user_email as string | null) ?? null,
    })),
    more: rows.length > PAGE,
  };
}

async function findBuyer(email: string): Promise<{ userId: string; subject: string }> {
  const user = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE LOWER(email) = ?', [email.trim().toLowerCase()]);
  if (!user) throw new OrderError('userNotFound');
  const [subject] = await getSubjects(user.id);
  if (!subject) throw new OrderError('notLinked');
  return { userId: user.id, subject };
}

/** 处理对不上的付款：给指定的用户开通，或者不开通（email 为空）。不开通的以后可以重新处理 */
export async function resolveReview(orderId: string, input: { email: string; months: number; reason: string }, actor: string): Promise<Order> {
  const order = await getOrder(orderId);
  if (!order) throw new OrderError('notFound');
  if (order.status !== 'review' && !isIgnored(order)) throw new OrderError('notReview');
  const buyer = input.email ? await findBuyer(input.email) : null;
  await appendEvent({
    id: `order.reviewed:${generateId()}`,
    orderId,
    type: 'order.reviewed',
    actor,
    payload: { ...(buyer ? { subject: buyer.subject, months: input.months } : { ignored: true }), paidAt: order.paidAt, reason: input.reason },
  });
  // 从开通时算起，处理得晚也不会少给时间。原来的付款时间留在事件里
  const { changes } = buyer
    ? await db.execute("UPDATE billing_orders SET status = 'paid', user_id = ?, subject = ?, months = ?, paid_at = ? WHERE id = ? AND status = ?", [
        buyer.userId,
        buyer.subject,
        input.months,
        Date.now(),
        orderId,
        order.status,
      ])
    : await db.execute("UPDATE billing_orders SET status = 'closed' WHERE id = ? AND status = 'review'", [orderId]);
  if (changes === 0) throw new OrderError('notReview');
  const done = (await getOrder(orderId))!;
  if (buyer) await completeGrant(orderId, orderGrant(done)!, actor);
  return done;
}

/** 赠送时长。requestId 由页面生成，重复提交只送一次 */
export async function giftPlan(
  input: { email: string; planCode: string; months: number; reason: string; requestId: string },
  actor: string,
): Promise<Order> {
  const tier = (await getBillingSettings()).tiers.find((t) => t.code === input.planCode);
  if (!tier) throw new OrderError('noTier');
  const { userId, subject } = await findBuyer(input.email);

  const now = Date.now();
  // 先记下是谁送的，再建订单。订单编号固定，重试时还是同一张
  const id = input.requestId;
  await appendEvent({ id: `order.gifted:${id}`, orderId: id, type: 'order.gifted', actor, payload: { months: input.months, reason: input.reason } });
  await insertOrder({
    id,
    reference: newReference(),
    userId,
    subject,
    planCode: tier.code,
    skuCode: MANUAL_CHANNEL,
    months: input.months,
    amountCents: 0,
    paidCents: 0,
    currency: 'CNY',
    channel: MANUAL_CHANNEL,
    tradeNo: id,
    status: 'paid',
    createdAt: now,
    paidAt: now,
    refundedAt: null,
    refundedCents: null,
    affiliateClickId: null,
    note: input.reason,
  });
  const order = await getOrderByTradeNo(MANUAL_CHANNEL, id);
  if (!order) throw new Error('订单没有保存成功');
  // 上一次其实送出去了，这次又改了内容，不能当作成功
  if (order.userId !== userId || order.months !== input.months || order.planCode !== tier.code) throw new OrderError('giftChanged');
  // 重复提交时，订单可能已经撤销
  if (order.status === 'paid') await completeGrant(order.id, orderGrant(order)!, actor);
  return order;
}

export interface Refund {
  /** 退了多少钱 */
  cents: number;
  /** 退款后还保留几个月，0 表示全部撤销 */
  keepMonths: number;
  reason: string;
}

/** 部分退款后，保留的月数另写一份权益 */
const keptGrantId = (orderId: string) => `${orderId}:r1`;
const refundEventId = (orderId: string) => `order.refund:${orderId}`;

/**
 * 记下已经在渠道后台完成的退款，并收回权益。本站不会退钱。
 * 先把决定记进 billing_events，之后每一步都照它执行，中途断开可以接着做完。
 */
export async function markRefunded(orderId: string, refund: Refund, actor: string): Promise<Order> {
  const order = await getOrder(orderId);
  if (!order) throw new OrderError('notFound');
  if (order.status !== 'paid') throw new OrderError('notPaid');
  if (refund.cents > (order.paidCents ?? 0)) throw new OrderError('badAmount');
  if (refund.keepMonths >= order.months) throw new OrderError('badMonths');
  const isNew = await appendEvent({ id: refundEventId(orderId), orderId, type: 'order.refund', actor, payload: { ...refund } });
  const done = await finishRefund(order);
  // 另一位管理员刚登记过，以先登记的为准
  if (!isNew && (done.cents !== refund.cents || done.keepMonths !== refund.keepMonths)) throw new OrderError('otherRefund');
  return (await getOrder(orderId))!;
}

async function finishRefund(order: Order): Promise<Refund> {
  const event = await getEvent(refundEventId(order.id));
  if (!event) throw new Error('没有退款记录');
  const refund = event.payload as Refund;
  const grant = orderGrant(order);
  if (grant) {
    // 先写保留的部分再撤销原来的，中途不会让用户失去权益
    if (refund.keepMonths > 0) {
      await completeGrant(order.id, { ...grant, grantId: keptGrantId(order.id), months: refund.keepMonths }, event.actor);
    }
    await revokeGrant(order.id, grant, event.createdAt, event.actor);
  }
  await db.execute("UPDATE billing_orders SET status = 'refunded', refunded_at = ?, refunded_cents = ? WHERE id = ? AND status = 'paid'", [
    event.createdAt,
    refund.cents,
    order.id,
  ]);
  return refund;
}

/** 登记了退款但没做完的，接着做完 */
export async function resumeRefunds(): Promise<number> {
  const rows = await db.query(
    `SELECT o.* FROM billing_orders o JOIN billing_events e ON e.order_id = o.id AND e.type = 'order.refund'
     WHERE o.status = 'paid' LIMIT 100`,
  );
  for (const row of rows) await finishRefund(toOrder(row));
  return rows.length;
}
