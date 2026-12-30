import { generateId } from '@/lib/shared/utils';
import { getBillingSettings, type BillingSettings, type BillingSku, type BillingTier } from '../billing-settings';
import { channelFor, getChannel } from '../channels';
import { getSubjects } from './buyer';
import { insertOrder, newReference, type Order } from './store';

/** 现在能买的规格。没开放购买时只有管理员能买，用来先试一笔 */
export function sellableSkus(settings: BillingSettings, tier: BillingTier, isAdmin: boolean): BillingSku[] {
  if (!settings.enabled || !(settings.salesOpen || isAdmin)) return [];
  return tier.skus.filter((sku) => sku.onSale && channelFor(settings, sku) !== null);
}

export type CheckoutError = 'notOnSale' | 'notLinked';

export async function createOrder(input: {
  userId: string;
  skuCode: string;
  isAdmin: boolean;
  affiliateClickId: string | null;
}): Promise<{ order: Order } | { error: CheckoutError }> {
  const settings = await getBillingSettings();
  const offer = settings.tiers
    .flatMap((tier) => sellableSkus(settings, tier, input.isAdmin).map((sku) => ({ tier, sku })))
    .find(({ sku }) => sku.code === input.skuCode);
  if (!offer) return { error: 'notOnSale' };
  const [subject] = await getSubjects(input.userId);
  if (!subject) return { error: 'notLinked' };

  const { tier, sku } = offer;
  const order: Order = {
    id: generateId(),
    reference: newReference(),
    userId: input.userId,
    subject,
    planCode: tier.code,
    skuCode: sku.code,
    months: sku.months,
    amountCents: sku.priceCents,
    paidCents: null,
    currency: sku.currency,
    channel: channelFor(settings, sku)!,
    tradeNo: null,
    status: 'pending',
    createdAt: Date.now(),
    paidAt: null,
    refundedAt: null,
    refundedCents: null,
    affiliateClickId: input.affiliateClickId,
    note: null,
  };
  await insertOrder(order);
  return { order };
}

/** 去付款的地址；这个规格现在不能买时返回 null */
export async function getCheckoutUrl(order: Order, isAdmin: boolean): Promise<string | null> {
  const settings = await getBillingSettings();
  const sku = settings.tiers.flatMap((tier) => sellableSkus(settings, tier, isAdmin)).find((s) => s.code === order.skuCode);
  // 改过价或月数的不能再用旧订单付款，要重新下单
  if (!sku || sku.months !== order.months || sku.priceCents !== order.amountCents) return null;
  return getChannel(order.channel)?.checkoutUrl(sku, order.reference) ?? null;
}
