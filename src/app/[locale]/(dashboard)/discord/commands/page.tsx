import { getTranslations } from 'next-intl/server';
import { DiscordCommandCreator } from '@/components/discord/command-creator';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { listAccessibleBots } from '@/lib/auth/permissions';

export default async function DiscordCommandsPage() {
  const t = await getTranslations('DiscordCommandCreator');
  const bots = await listAccessibleBots('discord');
  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <div>
        <h1 className="text-[22px] font-semibold">{t('pageTitle')}</h1>
        <p className="mt-1 text-muted-foreground">{t('pageDescription')}</p>
      </div>
      {bots.length > 0 ? (
        <DiscordCommandCreator bots={bots.map(({ id, name }) => ({ id, name }))} />
      ) : (
        <div className="space-y-4">
          <p>{t('noBots')}</p>
          <Button asChild>
            <Link href="/adapter/new">{t('addBot')}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
