import { getTranslations } from 'next-intl/server';
import { listAccessibleBots } from '@/lib/auth/permissions';
import { DiscordCommandCreator } from '@/components/discord/command-creator';

export default async function DiscordCommandsPage() {
  const t = await getTranslations('DiscordCommandCreator');
  const bots = await listAccessibleBots('discord');
  const simpleBots = bots.map((b) => ({ id: b.id, name: b.name }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold mb-2">{t('pageTitle')}</h1>
        <p className="text-muted-foreground">{t('pageDescription')}</p>
      </div>

      {simpleBots.length === 0 ? (
        <div className="rounded border p-4 text-sm text-muted-foreground">
          {t('noBots')}
        </div>
      ) : (
        <DiscordCommandCreator bots={simpleBots} />
      )}
    </div>
  );
}
