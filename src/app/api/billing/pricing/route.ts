import { NextResponse } from 'next/server';
import { getPurchaseUrlsByProduct } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';
import { getManagedLlmSettings } from '@/lib/billing/managed-llm-settings';
import { getPlatformSettings } from '@/lib/platform-settings';

/** 公开定价接口，供 /pricing 页面展示 */
export async function GET() {
  const [accessHub, freeLimits, managedLlm, purchaseUrls] = await Promise.all([
    getAccessHubSettings(),
    getPlatformSettings(),
    getManagedLlmSettings(),
    getPurchaseUrlsByProduct(),
  ]);

  const builtInModels =
    managedLlm.enabled && managedLlm.apiKey.trim()
      ? managedLlm.models
          .filter((m) => m.enabled)
          .map((m) => ({
            id: m.id,
            displayName: m.displayName,
            description: m.description,
            requiresPaidPlan: m.requiresPaidPlan,
          }))
      : [];

  const configuredTiers = accessHub.tiers ?? [];
  const paidTiers =
    configuredTiers.length > 0
      ? configuredTiers.map((t) => ({
          code: t.code,
          name: t.name,
          description: t.description,
          priceLabel: t.priceLabel,
          monthlyCreditUsdMicros: t.monthlyCreditUsdMicros,
          allowManagedModels: t.allowManagedModels,
          limits: t.limits,
          highlights: t.highlights,
          purchaseUrl: t.product ? (purchaseUrls[t.product] ?? null) : null,
        }))
      : [
          {
            code: 'pro',
            name: 'Pro',
            description: '适合商业化机器人与高频 AI 自动回复',
            priceLabel: '',
            monthlyCreditUsdMicros: accessHub.paidMonthlyCreditUsdMicros ?? 10_000_000,
            allowManagedModels: accessHub.paidAllowManagedModels ?? true,
            limits: accessHub.limits,
            highlights: [],
            purchaseUrl: accessHub.product ? (purchaseUrls[accessHub.product] ?? null) : null,
          },
        ];

  return NextResponse.json({
    accessHubEnabled: accessHub.enabled,
    freeTier: {
      code: 'free',
      name: 'Free',
      monthlyCreditUsdMicros: accessHub.freeMonthlyCreditUsdMicros ?? 0,
      allowManagedModels: accessHub.freeAllowManagedModels ?? false,
      limits: {
        maxBotsPerUser: freeLimits.maxBotsPerUser,
        maxFlowsPerUser: freeLimits.maxFlowsPerUser,
        maxTriggersPerUser: freeLimits.maxTriggersPerUser,
        maxJobsPerUser: freeLimits.maxJobsPerUser,
        maxScheduledTasksPerUser: freeLimits.maxScheduledTasksPerUser,
        callApiPerMinutePerUser: freeLimits.callApiPerMinutePerUser,
        aiRequestsPerMinutePerUser: freeLimits.aiRequestsPerMinutePerUser,
        botActionsPerMinutePerUser: freeLimits.botActionsPerMinutePerUser,
      },
    },
    paidTiers,
    builtInModels,
  });
}
