import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/page';

export default async function NotFound() {
  const t = await getTranslations('NotFoundPage');
  return (
    <main className="auth-shell flex min-h-screen items-center justify-center p-4">
      <EmptyState
        illustration="not-found"
        title={t('title')}
        description={t('description')}
        action={
          <Button asChild>
            <Link href="/dashboard">{t('back')}</Link>
          </Button>
        }
      />
    </main>
  );
}
