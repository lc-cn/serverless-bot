import { getTranslations } from 'next-intl/server';
import { AddBot } from '@/components/bot/add-bot';
import { requireAuth } from '@/lib/auth/permissions';
import { listAddBotPlatforms } from '@/lib/bots/add-bot-platforms';
import { hasAnyPermission } from '@/lib/persistence';

export default async function NewBotPage() {
  const { user } = await requireAuth();
  if (hasAnyPermission(user.permissions || [], ['bots:create', 'bots:manage'])) {
    return <AddBot platforms={await listAddBotPlatforms(user)} />;
  }
  const t = await getTranslations('AddBot');
  return <p className="py-12 text-center text-muted-foreground">{t('readOnly')}</p>;
}
