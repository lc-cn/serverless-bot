import { getTranslations } from 'next-intl/server';
import { ChevronRight, Plus } from 'lucide-react';
import { ScheduleList, type ScheduleRow } from '@/components/schedule/schedule-list';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { readMessageJob } from '@/lib/bots/scheduled-message';
import { startOf, stepsOf } from '@/lib/canvas/graph';
import { listOwnerCanvases } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import { nextRunAt } from '@/lib/runtime/cron-due';
import { toCron } from '@/lib/shared/schedule-time';
import { SCHEDULE_EXAMPLES } from '@/lib/shared/schedule-examples';

export default async function SchedulePage() {
  const { user } = await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  const [tasks, jobs, bots, canvases] = await Promise.all([
    storage.listScheduledTasksForUser(user.id),
    storage.listJobsForUser(user.id),
    storage.getBots(user.id),
    listOwnerCanvases(user.id),
  ]);
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const botOf = new Map(bots.map((b) => [b.id, b]));
  const now = new Date().getTime();
  const rows: ScheduleRow[] = tasks.map((task) => ({
    ...task,
    message: readMessageJob(jobOf.get(task.jobId)),
    jobName: jobOf.get(task.jobId)?.name ?? task.name,
    botName: botOf.get(task.botId)?.name ?? task.botId,
    platform: botOf.get(task.botId)?.platform ?? '',
    nextRunAt: nextRunAt(task.cronExpr, task.timezone, now),
  }));
  // 在画布里搭的、到点开始的流程也列在这里
  for (const { id, botId, name, enabled, event, graph, lastRunAt } of canvases) {
    if (event !== 'time') continue;
    const { at, timezone, to } = startOf(graph).data;
    const steps = stepsOf(graph);
    const only = steps.length === 1 && steps[0].kind === 'reply' ? steps[0].texts[0] : null;
    const cronExpr = toCron(at);
    rows.push({
      id,
      botId,
      enabled,
      cronExpr,
      timezone,
      canvas: true,
      message: { ...to, text: only || t('runsJob', { name }) },
      jobName: name,
      botName: botOf.get(botId)?.name ?? botId,
      platform: botOf.get(botId)?.platform ?? '',
      nextRunAt: nextRunAt(cronExpr, timezone, now),
      lastRunAt,
    });
  }
  const newTask = (
    <Button asChild>
      <Link href="/schedule/new">
        <Plus aria-hidden />
        {t('newTask')}
      </Link>
    </Button>
  );
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} actions={bots.length > 0 ? newTask : undefined} />
      {rows.length > 0 ? (
        <ScheduleList tasks={rows} />
      ) : bots.length === 0 ? (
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
      ) : (
        <Card className="gap-4 p-5">
          <div>
            <h2 className="text-base font-semibold">{t('emptyTitle')}</h2>
            <p className="text-sm text-muted-foreground">{t('emptyHint')}</p>
          </div>
          <ul className="grid gap-3 md:grid-cols-3">
            {SCHEDULE_EXAMPLES.slice(0, 3).map(({ key }) => (
              <li key={key}>
                <Link
                  href={`/schedule/new?example=${key}`}
                  className="flex h-full items-center gap-3 rounded-xl border border-border bg-sunken p-4 text-sm transition-colors hover:border-primary-line focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block font-medium">{t(`examples.${key}.title`)}</span>
                    <span className="block text-xs text-muted-foreground">{t(`examples.${key}.text`)}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
