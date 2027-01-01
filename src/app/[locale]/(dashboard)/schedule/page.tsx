import { getLocale, getTranslations } from 'next-intl/server';
import { Plus } from 'lucide-react';
import { AutoMessages } from '@/components/schedule/auto-messages';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page';
import { Link, redirect } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';

/** 自动消息在各个机器人里面。这里把几个机器人的放在一起看，只有一个时直接去它那里 */
export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ bot?: string }> }) {
  const { user } = await requireAuth();
  const { bot: wanted } = await searchParams;
  const bots = await storage.getBots(user.id);
  const only = bots.length === 1 ? bots[0] : bots.find((b) => b.id === wanted);
  if (only) redirect({ href: `/adapter/${only.platform}/${only.id}?tab=auto`, locale: await getLocale() });
  const t = await getTranslations('Dashboard.schedule');
  return (
    <div className="space-y-6">
      <PageHeader
        title={t('titleAll')}
        description={t('description')}
        actions={
          bots.length > 0 ? (
            <Button asChild>
              <Link href="/schedule/new">
                <Plus aria-hidden />
                {t('newTask')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <AutoMessages userId={user.id} />
    </div>
  );
}
