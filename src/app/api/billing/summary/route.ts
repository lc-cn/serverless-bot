import { NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { getPurchaseUrl } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';
import { getOwnModelUsage, getUserMonthlyUsageStats, listUserUsageLedger } from '@/lib/billing/credits';
import { listManagedModels } from '@/lib/billing/managed-chat';
import { getUserActivePlan } from '@/lib/billing/plan';
import { getCurrentBillingMonth } from '@/lib/billing/usage-totals';
import { storage } from '@/lib/persistence';

export async function GET() {
  const { error, session } = await apiRequireAuth();
  if (error) return error;

  const userId = session!.user.id;
  const billingMonth = getCurrentBillingMonth();
  const [accessHub, models, plan, aiUsage, ownUsage, ledger, bots, flows, scheduledTasks, accounts, purchaseUrl] =
    await Promise.all([
      getAccessHubSettings(),
      listManagedModels(userId),
      getUserActivePlan(userId),
      getUserMonthlyUsageStats(userId, billingMonth),
      getOwnModelUsage(userId, billingMonth),
      listUserUsageLedger(userId, 30),
      storage.countOwned('bots', userId),
      storage.countOwned('flows', userId),
      storage.countOwned('scheduled_tasks', userId),
      storage.listOAuthAccountsForUser(userId),
      getPurchaseUrl(),
    ]);

  return NextResponse.json({
    billingMonth,
    accessHubEnabled: accessHub.enabled,
    profilehubLinked: accounts.some((a) => a.provider === 'profilehub'),
    plan,
    resourceCounts: { bots, flows, scheduledTasks },
    aiUsage,
    ownUsage,
    models,
    purchaseUrl,
    ledger,
  });
}
