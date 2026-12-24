import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { ScheduleRuns } from '@/components/schedule/schedule-runs';
import { requireAuth } from '@/lib/auth/permissions';
import { storage } from '@/lib/persistence';

export default async function EditSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireAuth();
  const { id } = await params;
  const task = await storage.getScheduledTaskForUser(id, user.id);
  if (!task) notFound();

  const t = await getTranslations('Dashboard.schedule');
  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">{t('editTask')}</h1>
      <ScheduleForm task={task} />
      <ScheduleRuns taskId={task.id} />
    </div>
  );
}
