import { getPlatformSettings } from '@/lib/platform-settings';
import { getBillingSettings } from './billing-settings';
import { sellableSkus } from './orders/checkout';
import { getManagedLlmSettings } from './managed-llm-settings';

/** 定价页的内容。没有启用付费版时只有免费版，没开放购买时没有价格 */
export async function getPricing({ isAdmin = false } = {}) {
  const [billing, platform, managed] = await Promise.all([
    getBillingSettings(),
    getPlatformSettings(),
    getManagedLlmSettings(),
  ]);
  const aiReady = managed.enabled && Boolean(managed.apiKey.trim());
  const freeTokens = aiReady && billing.free.allowManagedModels ? billing.free.monthlyTokens : 0;
  const paidTokens = (tokens: number, allowed: boolean) =>
    aiReady ? Math.max(freeTokens, allowed ? tokens : 0) : 0;

  const tiers = billing.tiers.map((t) => ({
    code: t.code,
    name: t.name,
    description: t.description,
    limits: t.limits,
    highlights: t.highlights,
    monthlyTokens: paidTokens(t.monthlyTokens, t.allowManagedModels),
    skus: sellableSkus(billing, t, isAdmin).map(({ code, months, priceCents, currency }) => ({ code, months, priceCents, currency })),
  }));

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
    salesOpen: billing.salesOpen,
    paidTiers: billing.enabled ? tiers : [],
    models: aiReady
      ? managed.models
          .filter((m) => m.enabled && (billing.enabled || !m.requiresPaidPlan))
          .map(({ id, displayName, description, requiresPaidPlan }) => ({ id, displayName, description, requiresPaidPlan }))
      : [],
  };
}
