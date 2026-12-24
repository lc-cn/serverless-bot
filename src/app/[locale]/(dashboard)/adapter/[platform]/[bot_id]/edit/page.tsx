import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import { getAccessibleBot } from '@/lib/auth/permissions';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { BotEditForm } from '@/components/bot/bot-edit-form';
import { adapterRegistry } from '@/core';
import '@/adapters';

interface BotEditPageProps {
  params: Promise<{ platform: string; bot_id: string }>;
}

export default async function BotEditPage({ params }: BotEditPageProps) {
  const { platform, bot_id } = await params;

  const bot = await getAccessibleBot(bot_id);
  const adapter = adapterRegistry.get(platform);
  const botConfigUISchema = adapter?.getBotConfigUISchema();

  if (!bot || bot.platform !== platform) return <BotNotFound />;

  const t = await getTranslations('BotPage');

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href={`/adapter/${platform}/${bot_id}`}>
          <Button variant="ghost" size="icon">
            <ArrowLeft className="w-4 h-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold">{t('editTitle', { name: bot.name })}</h1>
        </div>
      </div>

      <BotEditForm platform={platform} bot={toPublicBot(bot)} botConfigSchema={botConfigUISchema} />
    </div>
  );
}
