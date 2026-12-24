import { getPlatformSettings } from '@/lib/platform-settings';
import { getPurchaseUrlsByProduct } from './accesshub-events';
import { getAccessHubSettings } from './accesshub-settings';
import { getManagedLlmSettings } from './managed-llm-settings';

/** 定价页的内容。没有启用购买时只有免费版 */
export async function getPricing() {
  const [accessHub, platform, managed, purchaseUrls] = await Promise.all([
    getAccessHubSettings(),
    getPlatformSettings(),
    getManagedLlmSettings(),
    getPurchaseUrlsByProduct(),
  ]);
  const aiReady = managed.enabled && Boolean(managed.apiKey.trim());
  const freeTokens = aiReady && accessHub.freeAllowManagedModels ? (accessHub.freeMonthlyTokens ?? 0) : 0;
  const paidTokens = (tokens: number, allowed: boolean) =>
    aiReady ? Math.max(freeTokens, allowed ? tokens : 0) : 0;

  const tiers = accessHub.tiers?.length
    ? accessHub.tiers.map((t) => ({
        code: t.code,
        name: t.name,
        description: t.description,
        priceLabel: t.priceLabel,
        limits: t.limits,
        highlights: t.highlights,
        monthlyTokens: paidTokens(t.monthlyTokens, t.allowManagedModels),
        purchaseUrl: purchaseUrls[t.product] ?? null,
      }))
    : [
        {
          code: 'pro',
          name: 'Pro',
          description: '',
          priceLabel: '',
          limits: accessHub.limits,
          highlights: [] as string[],
          monthlyTokens: paidTokens(accessHub.paidMonthlyTokens ?? 0, accessHub.paidAllowManagedModels ?? true),
          purchaseUrl: purchaseUrls[accessHub.product] ?? null,
        },
      ];

  return {
    free: {
      limits: {
        maxBotsPerUser: platform.maxBotsPerUser,
        maxFlowsPerUser: platform.maxFlowsPerUser,
        maxScheduledTasksPerUser: platform.maxScheduledTasksPerUser,
        aiRequestsPerMinutePerUser: platform.aiRequestsPerMinutePerUser,
      },
      monthlyTokens: freeTokens,
    },
    paidTiers: accessHub.enabled ? tiers : [],
    models: aiReady
      ? managed.models
          .filter((m) => m.enabled && (accessHub.enabled || !m.requiresPaidPlan))
          .map(({ id, displayName, description, requiresPaidPlan }) => ({ id, displayName, description, requiresPaidPlan }))
      : [],
  };
}
