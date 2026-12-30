import { getPlatformSettings } from '@/lib/platform-settings';
import { getBillingSettings } from './billing-settings';
import { getManagedLlmSettings } from './managed-llm-settings';

/** 定价页的内容。没有启用购买时只有免费版 */
export async function getPricing() {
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
    paidTiers: billing.enabled ? tiers : [],
    models: aiReady
      ? managed.models
          .filter((m) => m.enabled && (billing.enabled || !m.requiresPaidPlan))
          .map(({ id, displayName, description, requiresPaidPlan }) => ({ id, displayName, description, requiresPaidPlan }))
      : [],
  };
}
