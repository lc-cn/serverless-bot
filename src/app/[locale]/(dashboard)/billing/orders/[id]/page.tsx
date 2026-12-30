import { notFound } from 'next/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { getSubjects } from '@/lib/billing/orders/buyer';
import { getCheckoutUrl } from '@/lib/billing/orders/checkout';
import { buyerStatus, getOwnOrder } from '@/lib/billing/orders/store';
import { getPlanExpiresAt } from '@/lib/billing/plan';
import { hasPermission } from '@/lib/persistence';
import { OrderStatusCard } from './order-status-card';

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireAuth();
  const order = await getOwnOrder((await params).id, user.id, await getSubjects(user.id));
  if (!order) notFound();
  const unpaid = order.status === 'pending' || order.status === 'closed';
  return (
    <OrderStatusCard
      id={order.id}
      cents={order.paidCents ?? order.amountCents}
      currency={order.currency}
      checkoutUrl={unpaid && order.tradeNo === null ? await getCheckoutUrl(order, hasPermission(user.permissions ?? [], ['system:platform_settings'])) : null}
      initial={{ status: buyerStatus(order), months: order.months, expiresAt: order.status === 'paid' ? await getPlanExpiresAt(user.id) : null }}
    />
  );
}
