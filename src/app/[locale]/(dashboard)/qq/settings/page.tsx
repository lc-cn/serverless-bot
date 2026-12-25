import { getTranslations } from 'next-intl/server';
import { listAccessibleBots } from '@/lib/auth/permissions';
import { QQSettingsClient } from '@/components/qq/settings-client';

export default async function QQSettingsPage() {
  const t = await getTranslations('QQSettings');
  const bots = await listAccessibleBots('qq');
  const simpleBots = bots.map((b) => ({ id: b.id, name: b.name }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[22px] font-semibold mb-2">{t('pageTitle')}</h1>
        <p className="text-muted-foreground">{t('pageDescription')}</p>
      </div>

      {simpleBots.length === 0 ? (
        <div className="rounded border p-4 text-sm text-muted-foreground">
          {t('noBots')}
        </div>
      ) : (
        <QQSettingsClient bots={simpleBots} />
      )}
    </div>
  );
}
