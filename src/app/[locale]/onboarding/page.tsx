import { adapterRegistry } from '@/core';
import '@/adapters';
import { hasPermission, storage } from '@/lib/persistence';
import { requireAuth } from '@/lib/auth/permissions';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { QuickStart } from './quick-start';

export default async function OnboardingPage() {
  const { user } = await requireAuth();
  const can = (permission: string) => hasPermission(user.permissions || [], [permission]);
  const [bots, replyOptions] = await Promise.all([storage.getBots(user.id), getReplyOptions(user)]);

  return (
    <QuickStart
      platforms={adapterRegistry.getAll().map((adapter) => ({
        ...adapter.getInfo(),
        fields: adapter.getBotConfigUISchema().fields,
        guide: adapter.getSetupGuide(),
      }))}
      bots={bots.filter((b) => b.enabled).map(({ id, name, platform, enabled }) => ({ id, name, platform, enabled }))}
      {...replyOptions}
      canCreate={can('bots:create') && can('flows:create')}
    />
  );
}
