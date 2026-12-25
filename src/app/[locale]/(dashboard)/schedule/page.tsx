import { getTranslations } from 'next-intl/server';
import { Plus } from 'lucide-react';
import { ScheduleList } from '@/components/schedule/schedule-list';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { readMessageJob } from '@/lib/bots/scheduled-message';
import { storage } from '@/lib/persistence';

export default async function SchedulePage() {
  const { user } = await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  const [tasks, jobs, bots] = await Promise.all([
    storage.listScheduledTasksForUser(user.id),
    storage.listJobsForUser(user.id),
    storage.getBots(user.id),
  ]);
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const botName = new Map(bots.map((b) => [b.id, b.name]));
  const rows = tasks.map((task) => ({
    ...task,
    message: readMessageJob(jobOf.get(task.jobId)),
    jobName: jobOf.get(task.jobId)?.name ?? task.name,
    botName: botName.get(task.botId) ?? task.botId,
  }));
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        {bots.length > 0 ? (
          <Button asChild>
            <Link href="/schedule/new">
              <Plus aria-hidden />
              {t('newTask')}
            </Link>
          </Button>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <ScheduleList tasks={rows} />
      ) : (
        <p className="py-12 text-center text-muted-foreground">{t(bots.length > 0 ? 'empty' : 'needBot')}</p>
      )}
    </div>
  );
}
