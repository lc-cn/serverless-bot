import { adapterRegistry } from '@/core';
import '@/adapters';
import { hasPermission, storage } from '@/lib/persistence';
import { requireAuth } from '@/lib/auth/permissions';
import { LLM_VENDOR_OPTIONS } from '@/llm/vendor-catalog';
import { QuickStart } from './quick-start';

export default async function OnboardingPage() {
  const { user } = await requireAuth();
  const can = (permission: string) => hasPermission(user.permissions || [], [permission]);
  const canUseAi = can('agents:manage');

  const [bots, models] = await Promise.all([
    storage.getBots(user.id),
    canUseAi ? storage.getLlmVendorModelsByOwner(user.id) : [],
  ]);

  return (
    <QuickStart
      platforms={adapterRegistry.getAll().map((adapter) => ({
        ...adapter.getInfo(),
        fields: adapter.getBotConfigUISchema().fields,
        guide: adapter.getSetupGuide(),
      }))}
      bots={bots.filter((b) => b.enabled).map(({ id, name, platform, enabled }) => ({ id, name, platform, enabled }))}
      models={models.map(({ id, modelId, displayName }) => ({ id, name: displayName || modelId }))}
      vendors={LLM_VENDOR_OPTIONS.map(({ id, label, hint }) => ({
        id,
        label,
        // 有固定地址的厂商直接填好
        baseUrl: hint && /^https:\/\/[\x21-\x7e]+$/.test(hint) ? hint : '',
      }))}
      canCreate={can('bots:create') && can('flows:create')}
      canUseAi={canUseAi}
    />
  );
}
