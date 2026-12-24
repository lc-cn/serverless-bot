import { NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import {
  getManagedLlmSettings,
  toManagedModelRef,
} from '@/lib/billing/managed-llm-settings';
import { getUserActivePlan } from '@/lib/billing/plan';
import {
  getCurrentBillingMonth,
  getPlatformMonthlySpendMicros,
  getUserMonthlyManagedSpendMicros,
} from '@/lib/billing/credits';

export async function GET() {
  const { error, session } = await apiRequireAuth();
  if (error) return error;

  const userId = session!.user.id;
  const [settings, plan] = await Promise.all([
    getManagedLlmSettings(),
    getUserActivePlan(userId),
  ]);

  if (!settings.enabled || !settings.apiKey.trim()) {
    return NextResponse.json({
      enabled: false,
      providerName: settings.providerName,
      models: [],
    });
  }

  const billingMonth = getCurrentBillingMonth();
  const [userSpent, poolSpent] = await Promise.all([
    getUserMonthlyManagedSpendMicros(userId, billingMonth),
    getPlatformMonthlySpendMicros(settings.providerId, billingMonth),
  ]);

  const poolExhausted =
    settings.monthlyBudgetUsdMicros > 0 && poolSpent >= settings.monthlyBudgetUsdMicros;

  const models = settings.models
    .filter((m) => m.enabled)
    .map((m) => ({
      ref: toManagedModelRef(m.id),
      id: m.id,
      displayName: m.displayName,
      description: m.description,
      upstreamModel: m.upstreamModel,
      inputPricePerMtokMicros: m.inputPricePerMtokMicros,
      outputPricePerMtokMicros: m.outputPricePerMtokMicros,
      requiresPaidPlan: m.requiresPaidPlan,
      isDefault: m.isDefault,
      accessible: plan.allowManagedModels && (!m.requiresPaidPlan || plan.paid),
    }));

  return NextResponse.json({
    enabled: true,
    providerName: settings.providerName,
    protocol: settings.protocol,
    poolExhausted,
    userPlan: {
      paid: plan.paid,
      tierName: plan.tierName,
      allowManagedModels: plan.allowManagedModels,
      monthlyCreditUsdMicros: plan.monthlyCreditUsdMicros,
      spentUsdMicros: userSpent,
    },
    models,
  });
}
