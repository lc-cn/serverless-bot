import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { storage } from '@/lib/persistence';
import { SCHEDULE_EXAMPLES } from '@/lib/shared/schedule-examples';

export default async function NewSchedulePage({ searchParams }: { searchParams: Promise<{ example?: string; bot?: string }> }) {
  const { user } = await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  const bots = (await storage.getBots(user.id)).filter(isBotOn);
  const { example: key, bot } = await searchParams;
  const example = SCHEDULE_EXAMPLES.find((e) => e.key === key);
  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <PageHeader title={t('newTask')} />
      {bots.length > 0 ? (
        <ScheduleForm
          bots={bots.map(({ id, name, platform }) => ({ id, name, platform }))}
          botId={bots.some((b) => b.id === bot) ? bot : undefined}
          example={example && { at: example.at, text: t(`examples.${example.key}.text`) }}
        />
      ) : (
        <Card className="p-5">
          <EmptyState
            illustration="tasks"
            title={t('needBot')}
            action={
              <Button asChild>
                <Link href="/adapter/new">{t('addBot')}</Link>
              </Button>
            }
          />
        </Card>
      )}
    </div>
  );
}
