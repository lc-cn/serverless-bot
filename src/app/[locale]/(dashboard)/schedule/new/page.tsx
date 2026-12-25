import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';

export default async function NewSchedulePage() {
  const { user } = await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  const all = await storage.getBots(user.id);
  const bots = all.filter((b) => b.enabled);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{t('newTask')}</h1>
      {bots.length > 0 ? (
        <ScheduleForm bots={bots.map(({ id, name, platform }) => ({ id, name, platform }))} />
      ) : (
        <Card>
          <CardContent className="space-y-4 p-6">
            <p>{t(all.length > 0 ? 'needBotOn' : 'needBot')}</p>
            <Button asChild>
              <Link href={all.length > 0 ? '/dashboard' : '/adapter/new'}>{t(all.length > 0 ? 'openBots' : 'addBot')}</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
