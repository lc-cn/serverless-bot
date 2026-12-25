import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { ScheduleRuns } from '@/components/schedule/schedule-runs';
import { requireAuth } from '@/lib/auth/permissions';
import { readMessageJob } from '@/lib/bots/scheduled-message';
import { storage } from '@/lib/persistence';

export default async function EditSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireAuth();
  const { id } = await params;
  const task = await storage.getScheduledTaskForUser(id, user.id);
  if (!task) notFound();

  const t = await getTranslations('Dashboard.schedule');
  const [job, bots] = await Promise.all([storage.getJobForUser(task.jobId, user.id), storage.getBots(user.id)]);
  // 停用的机器人不能选，除非这条本来就用它
  const usable = bots.filter((b) => b.enabled || b.id === task.botId);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{t('editTask')}</h1>
      <ScheduleForm
        task={{ ...task, message: readMessageJob(job) }}
        jobName={job?.name}
        bots={usable.map(({ id: botId, name, platform }) => ({ id: botId, name, platform }))}
      />
      <ScheduleRuns taskId={task.id} />
    </div>
  );
}
