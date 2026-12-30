import { db } from '@/lib/data-layer';
import { syncBotPausesOf } from '../bot-pauses';
import { GRANT_ISSUER, writeGrant, type Grant } from '../grants';
import { appendEvent, toOrder, type Order } from './store';

const SYSTEM = 'system';

/** 发给其他服务也能用的格式，字段名以后不要改 */
const eventPayload = (grant: Grant, occurredAt: number) => ({
  grantId: grant.grantId,
  product: grant.product,
  months: grant.months,
  buyer: { issuer: GRANT_ISSUER, subject: grant.subject },
  occurredAt: new Date(occurredAt).toISOString(),
});

export async function completeGrant(orderId: string, grant: Grant, actor = SYSTEM): Promise<void> {
  await appendEvent({
    id: `purchase.completed:${grant.grantId}`,
    orderId,
    type: 'purchase.completed',
    actor,
    payload: eventPayload(grant, grant.completedAt),
  });
  await writeGrant(grant);
  await syncBotPausesOf(grant.subject);
}

export async function revokeGrant(orderId: string, grant: Grant, at: number, actor = SYSTEM): Promise<void> {
  await appendEvent({
    id: `purchase.revoked:${grant.grantId}`,
    orderId,
    type: 'purchase.revoked',
    actor,
    payload: eventPayload(grant, at),
  });
  await writeGrant(grant, at);
  await syncBotPausesOf(grant.subject);
}

/** 订单对应的权益，编号就是订单编号。还不知道买家或没有付款时返回 null */
export function orderGrant(order: Order): Grant | null {
  if (!order.subject || order.paidAt === null) return null;
  return {
    grantId: order.id,
    subject: order.subject,
    product: order.planCode,
    months: order.months,
    completedAt: order.paidAt,
  };
}

/** 付款已确认、权益还没写上的订单（中途断开），补上权益 */
export async function repairMissingGrants(): Promise<number> {
  const rows = await db.query(
    `SELECT o.* FROM billing_orders o
     WHERE o.status = 'paid' AND o.subject IS NOT NULL AND o.paid_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM accesshub_purchases p WHERE p.grant_id = o.id)
     ORDER BY o.paid_at LIMIT 100`,
  );
  for (const row of rows) {
    const order = toOrder(row);
    await completeGrant(order.id, orderGrant(order)!);
  }
  return rows.length;
}
