import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/page';

export function BotNotFound() {
  const t = useTranslations('BotPage');
  return (
    <EmptyState
      illustration="not-found"
      title={t('notFound')}
      action={
        <Button asChild>
          <Link href="/dashboard">{t('backToAdapters')}</Link>
        </Button>
      }
    />
  );
}
