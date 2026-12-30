import { NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { getBillingSettings } from '@/lib/billing/billing-settings';
import { getOwnModelUsage, getUserMonthlyUsageStats, listUserUsageLedger } from '@/lib/billing/credits';
import { listManagedModels } from '@/lib/billing/managed-chat';
import { sellableSkus } from '@/lib/billing/orders/checkout';
import { getSubjects } from '@/lib/billing/orders/buyer';
import { buyerStatus, listOwnOrders, MANUAL_CHANNEL } from '@/lib/billing/orders/store';
import { getUserActivePlan } from '@/lib/billing/plan';
import { getCurrentBillingMonth } from '@/lib/billing/usage-totals';
import { hasPermission, storage } from '@/lib/persistence';

export async function GET() {
  const { error, session } = await apiRequireAuth();
  if (error) return error;

  const userId = session!.user.id;
  const billingMonth = getCurrentBillingMonth();
  const [billing, models, plan, aiUsage, ownUsage, ledger, bots, flows, scheduledTasks, subjects] =
    await Promise.all([
      getBillingSettings(),
      listManagedModels(userId),
      getUserActivePlan(userId),
      getUserMonthlyUsageStats(userId, billingMonth),
      getOwnModelUsage(userId, billingMonth),
      listUserUsageLedger(userId, 30),
      storage.countOwned('bots', userId),
      storage.countOwned('flows', userId),
      storage.countOwned('scheduled_tasks', userId),
      getSubjects(userId),
    ]);

  const orders = await listOwnOrders(userId, subjects);
  const isAdmin = hasPermission(session!.user.permissions ?? [], ['system:platform_settings']);

  return NextResponse.json({
    billingMonth,
    paidPlanEnabled: billing.enabled,
    profilehubLinked: subjects.length > 0,
    purchasable: billing.tiers.some((tier) => sellableSkus(billing, tier, isAdmin).length > 0),
    orders: orders.map((order) => ({ ...order, status: buyerStatus(order) })).map(({ id, status, months, paidCents, amountCents, refundedCents, currency, channel, createdAt, paidAt }) => ({
      id,
      status,
      months,
      cents: paidCents ?? amountCents,
      refundedCents,
      currency,
      gifted: channel === MANUAL_CHANNEL,
      at: paidAt ?? createdAt,
    })),
    plan,
    resourceCounts: { bots, flows, scheduledTasks },
    aiUsage,
    ownUsage,
    models,
    ledger,
  });
}
