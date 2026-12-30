import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/permissions';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BillingSettingsClient } from './billing-settings-client';
import { OrdersPanel } from './orders-panel';
import { ManagedLlmPanel } from './managed-llm-panel';

export default async function BillingSettingsPage() {
  await requirePermission('system:platform_settings');
  const t = await getTranslations('BillingSettingsPage');

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-[22px] font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <Tabs defaultValue="plans" className="space-y-6">
        <TabsList>
          <TabsTrigger value="plans">{t('tabPlans')}</TabsTrigger>
          <TabsTrigger value="orders">{t('tabOrders')}</TabsTrigger>
          <TabsTrigger value="managed-llm">{t('tabBuiltInAi')}</TabsTrigger>
        </TabsList>
        <TabsContent value="plans">
          <BillingSettingsClient />
        </TabsContent>
        <TabsContent value="orders">
          <OrdersPanel />
        </TabsContent>
        <TabsContent value="managed-llm">
          <ManagedLlmPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
