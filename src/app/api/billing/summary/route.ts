import { NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { getPurchaseUrlsByProduct } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';
import {
  getCurrentBillingMonth,
  getPlatformMonthlySpendMicros,
  getUserMonthlyUsageStats,
  listUserUsageLedger,
} from '@/lib/billing/credits';
import { getManagedLlmSettings } from '@/lib/billing/managed-llm-settings';
import { getUserActivePlan } from '@/lib/billing/plan';
import { storage } from '@/lib/persistence';
import type { OwnedResource } from '@/lib/persistence/data';

const RESOURCES: OwnedResource[] = ['bots', 'flows', 'triggers', 'jobs', 'scheduled_tasks'];

export async function GET() {
  const { error, session } = await apiRequireAuth();
  if (error) return error;

  const userId = session!.user.id;
  const billingMonth = getCurrentBillingMonth();

  const [
    accessHub,
    managedLlm,
    plan,
    usageStats,
    ledger,
    counts,
    oauthAccounts,
    purchaseUrls,
  ] = await Promise.all([
    getAccessHubSettings(),
    getManagedLlmSettings(),
    getUserActivePlan(userId),
    getUserMonthlyUsageStats(userId, billingMonth),
    listUserUsageLedger(userId, 30),
    Promise.all(RESOURCES.map((r) => storage.countOwned(r, userId))),
    storage.listOAuthAccountsForUser(userId),
    getPurchaseUrlsByProduct(),
  ]);

  const poolSpentMicros =
    managedLlm.enabled && managedLlm.apiKey.trim()
      ? await getPlatformMonthlySpendMicros(managedLlm.providerId, billingMonth)
      : 0;

  const profilehubLinked = oauthAccounts.some((a) => a.provider === 'profilehub');

  const resourceCounts = {
    bots: counts[0],
    flows: counts[1],
    triggers: counts[2],
    jobs: counts[3],
    scheduled_tasks: counts[4],
  };

  return NextResponse.json({
    billingMonth,
    accessHubEnabled: accessHub.enabled,
    profilehubLinked,
    plan,
    resourceCounts,
    aiUsage: {
      ...usageStats,
      monthlyCreditUsdMicros: plan.monthlyCreditUsdMicros,
      remainingCreditUsdMicros:
        plan.monthlyCreditUsdMicros > 0
          ? Math.max(0, plan.monthlyCreditUsdMicros - usageStats.managedSpendMicros)
          : 0,
    },
    managedPool: {
      enabled: managedLlm.enabled && Boolean(managedLlm.apiKey.trim()),
      providerName: managedLlm.providerName,
      monthlyBudgetUsdMicros: managedLlm.monthlyBudgetUsdMicros,
      spentUsdMicros: poolSpentMicros,
      models: managedLlm.models
        .filter((m) => m.enabled)
        .map((m) => ({
          id: m.id,
          displayName: m.displayName,
          description: m.description,
          requiresPaidPlan: m.requiresPaidPlan,
          inputPricePerMtokMicros: m.inputPricePerMtokMicros,
          outputPricePerMtokMicros: m.outputPricePerMtokMicros,
        })),
    },
    purchaseUrl: accessHub.product ? (purchaseUrls[accessHub.product] ?? null) : null,
    tiers: (accessHub.tiers ?? []).map((t) => ({
      ...t,
      purchaseUrl: t.product ? (purchaseUrls[t.product] ?? null) : null,
    })),
    ledger,
  });
}
