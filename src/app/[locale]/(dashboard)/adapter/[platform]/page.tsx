import { notFound } from 'next/navigation';
import { AdapterPlatformView } from '@/components/adapter/adapter-platform-view';
import { adapterRegistry } from '@/core';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { listAccessibleBots, requireAuth } from '@/lib/auth/permissions';
import { hasAnyPermission } from '@/lib/persistence';

// 确保适配器被注册
import '@/adapters';

interface PageProps {
  params: Promise<{ platform: string }>;
}

export default async function AdapterPlatformPage({ params }: PageProps) {
  const { platform } = await params;

  const adapter = adapterRegistry.get(platform);
  if (!adapter) {
    notFound();
  }

  const permissions = (await requireAuth()).user.permissions || [];
  const adapterInfo = adapter.getInfo();
  const bots = (await listAccessibleBots(platform)).map(toPublicBot);
  const botConfigUISchema = adapter.getBotConfigUISchema();
  const guide = adapter.getSetupGuide();

  return (
    <AdapterPlatformView
      platform={platform}
      adapterInfo={{
        name: adapterInfo.name,
        description: adapterInfo.description,
        icon: adapterInfo.icon,
      }}
      initialBots={bots}
      botConfigSchema={botConfigUISchema}
      guide={guide}
      canCreate={hasAnyPermission(permissions, ['bots:create', 'bots:manage'])}
      canEdit={hasAnyPermission(permissions, ['bots:update', 'bots:manage', 'adapters:manage'])}
    />
  );
}
