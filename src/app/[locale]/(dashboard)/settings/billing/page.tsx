import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/permissions';
import { BillingSettingsClient } from './billing-settings-client';

export default async function BillingSettingsPage() {
  await requirePermission('system:platform_settings');
  const t = await getTranslations('BillingSettingsPage');

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <BillingSettingsClient />
    </div>
  );
}
