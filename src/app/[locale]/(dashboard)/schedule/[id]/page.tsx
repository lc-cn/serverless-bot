import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { ScheduleRuns } from '@/components/schedule/schedule-runs';
import { PageHeader } from '@/components/ui/page';
import { requireAuth } from '@/lib/auth/permissions';
import { publicMessage, readMessageJob } from '@/lib/bots/scheduled-message';
import { storage } from '@/lib/persistence';
import { isBotOn } from '@/lib/bots/is-bot-on';

export default async function EditSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireAuth();
  const { id } = await params;
  const task = await storage.getScheduledTaskForUser(id, user.id);
  if (!task) notFound();

  const t = await getTranslations('Dashboard.schedule');
  const [job, bots] = await Promise.all([storage.getJobForUser(task.jobId, user.id), storage.getBots(user.id)]);
  // 停用的机器人不能选，除非这条本来就用它
  const usable = bots.filter((b) => isBotOn(b) || b.id === task.botId);
  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <PageHeader title={t('editTask')} />
      <ScheduleForm
        task={{ ...task, message: publicMessage(readMessageJob(job)) }}
        jobName={job?.name}
        bots={usable.map(({ id: botId, name, platform }) => ({ id: botId, name, platform }))}
      />
      <ScheduleRuns taskId={task.id} zone={task.timezone} />
    </div>
  );
}
