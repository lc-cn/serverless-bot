import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';
import type { ConfirmedPayment } from '../channels/types';
import { completeGrant, orderGrant } from './entitle';
import { getOrderByTradeNo, getOrdersByReference, insertOrder, type Order } from './store';

/**
 * 记下一笔已确认的付款并开通。通知和定时核对都走这里，同一笔可以重复或同时处理。
 * 认不出买家、商品或金额不够时记为 review，由管理员处理。
 * 既不是本站的商品、也没有本站的订单编号时返回 null。
 */
export async function settlePayment(channel: string, payment: ConfirmedPayment): Promise<Order | null> {
  const order = (await getOrderByTradeNo(channel, payment.tradeNo)) ?? (await record(channel, payment));
  if (order?.status === 'paid') await completeGrant(order.id, orderGrant(order)!);
  return order;
}

async function record(channel: string, payment: ConfirmedPayment): Promise<Order | null> {
  const { bought } = payment;
  const started = payment.reference ? await getOrdersByReference(channel, payment.reference) : [];
  if (!bought && started.length === 0) return null;
  const buyer = started.find((o) => o.subject);
  const open = started.find((o) => o.tradeNo === null);

  // 买的就是下单时的规格，按下单时的价格核对，不受后来改价影响
  const original = bought && started.find((o) => o.planCode === bought.planCode && o.skuCode === bought.skuCode && o.months === bought.months);
  const due = original?.amountCents ?? bought?.priceCents ?? null;
  const enough = due !== null && payment.paidCents >= due && payment.currency === (original?.currency ?? payment.currency);
  const status = buyer && enough ? 'paid' : 'review';
  // 待处理的保留下单时的内容。实付金额不能当成应付，否则下一笔会按它核对
  const spec =
    status === 'review' && started.length > 0
      ? started[0]
      : { planCode: bought!.planCode, skuCode: bought!.skuCode, months: bought!.months, amountCents: due ?? payment.paidCents };

  if (open) {
    // 写入渠道订单号就算抢到，别的请求不会再改这张订单
    const claimed = await db
      .execute(
        `UPDATE billing_orders SET status = ?, trade_no = ?, paid_cents = ?, paid_at = ?, plan_code = ?, sku_code = ?, months = ?, amount_cents = ?
         WHERE id = ? AND trade_no IS NULL AND status IN ('pending', 'closed')`,
        [status, payment.tradeNo, payment.paidCents, payment.paidAt, spec.planCode, spec.skuCode, spec.months, spec.amountCents, open.id],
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
    // 不是本站发出的编号不记
    reference: started.length > 0 ? payment.reference! : '',
    userId: buyer?.userId ?? null,
    subject: buyer?.subject ?? null,
    planCode: spec.planCode,
    skuCode: spec.skuCode,
    months: spec.months,
    amountCents: spec.amountCents,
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
