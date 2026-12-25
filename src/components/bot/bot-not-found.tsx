import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';

export function BotNotFound() {
  const t = useTranslations('BotPage');
  return (
    <div className="space-y-4 py-8 text-center">
      <h1 className="text-2xl font-semibold">{t('notFound')}</h1>
      <Button asChild variant="outline">
        <Link href="/dashboard">{t('backToAdapters')}</Link>
      </Button>
    </div>
  );
}
