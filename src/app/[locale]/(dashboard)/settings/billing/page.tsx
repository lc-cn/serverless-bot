import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/permissions';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BillingSettingsClient } from './billing-settings-client';
import { ManagedLlmPanel } from './managed-llm-panel';

export default async function BillingSettingsPage() {
  await requirePermission('system:platform_settings');
  const t = await getTranslations('BillingSettingsPage');

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <Tabs defaultValue="accesshub" className="space-y-6">
        <TabsList>
          <TabsTrigger value="accesshub">AccessHub 订阅与配额</TabsTrigger>
          <TabsTrigger value="managed-llm">内置 Claude 模型 &amp; Ultra $200 额度池</TabsTrigger>
        </TabsList>
        <TabsContent value="accesshub">
          <BillingSettingsClient />
        </TabsContent>
        <TabsContent value="managed-llm">
          <ManagedLlmPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
