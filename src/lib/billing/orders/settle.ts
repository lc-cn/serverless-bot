import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';
import type { ConfirmedPayment } from '../channels/types';
import { completeGrant, orderGrant } from './entitle';
import { getOrderByTradeNo, getOrdersByReference, insertOrder, type Order } from './store';

/**
 * 记下一笔已确认的付款并开通。通知和定时核对都走这里，同一笔可以重复或同时处理。
 * 认不出买家或金额不够时记为 review，由管理员处理。
 */
export async function settlePayment(channel: string, payment: ConfirmedPayment): Promise<Order> {
  const order = (await getOrderByTradeNo(channel, payment.tradeNo)) ?? (await record(channel, payment));
  if (order.status === 'paid') await completeGrant(order.id, orderGrant(order)!);
  return order;
}

async function record(channel: string, payment: ConfirmedPayment): Promise<Order> {
  const started = payment.reference ? await getOrdersByReference(channel, payment.reference) : [];
  const buyer = started.find((o) => o.subject);
  const open = started.find((o) => o.tradeNo === null);

  // 买的就是下单时的规格，按下单时的价格核对，不受后来改价影响
  const original = started.find((o) => o.planCode === payment.planCode && o.months === payment.months);
  const due = original?.amountCents ?? payment.priceCents;
  const enough = due !== null && payment.paidCents >= due && payment.currency === (original?.currency ?? payment.currency);
  const status = buyer && enough ? 'paid' : 'review';
  const amountCents = due ?? payment.paidCents;

  if (open) {
    // 写入渠道订单号就算抢到，别的请求不会再改这张订单
    const claimed = await db
      .execute(
        `UPDATE billing_orders SET status = ?, trade_no = ?, paid_cents = ?, paid_at = ?, plan_code = ?, sku_code = ?, months = ?, amount_cents = ?
         WHERE id = ? AND trade_no IS NULL AND status IN ('pending', 'closed')`,
        [status, payment.tradeNo, payment.paidCents, payment.paidAt, payment.planCode, payment.skuCode, payment.months, amountCents, open.id],
      )
      .catch(async (error) => {
        // 唯一索引挡下：同一笔付款刚被别的请求记到另一张订单上
        if (await getOrderByTradeNo(channel, payment.tradeNo)) return { changes: 0 };
        throw error;
      });
    if (claimed.changes > 0) return found(channel, payment.tradeNo);
  }

  // 没有下过单，或者同一个付款页付了第二次。重复插入由唯一索引挡住
  await insertOrder({
    id: generateId(),
    reference: payment.reference ?? '',
    userId: buyer?.userId ?? null,
    subject: buyer?.subject ?? null,
    planCode: payment.planCode,
    skuCode: payment.skuCode,
    months: payment.months,
    amountCents,
    paidCents: payment.paidCents,
    currency: payment.currency,
    channel,
    tradeNo: payment.tradeNo,
    status,
    createdAt: Date.now(),
    paidAt: payment.paidAt,
    refundedAt: null,
    refundedCents: null,
    affiliateClickId: buyer?.affiliateClickId ?? null,
    note: null,
  });
  return found(channel, payment.tradeNo);
}

async function found(channel: string, tradeNo: string): Promise<Order> {
  const order = await getOrderByTradeNo(channel, tradeNo);
  if (!order) throw new Error('订单没有保存成功');
  return order;
}
