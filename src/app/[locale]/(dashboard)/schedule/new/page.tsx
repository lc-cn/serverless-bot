import { getTranslations } from 'next-intl/server';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { requireAuth } from '@/lib/auth/permissions';

export default async function NewSchedulePage() {
  await requireAuth();
  const t = await getTranslations('Dashboard.schedule');
  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">{t('newTask')}</h1>
      <ScheduleForm />
    </div>
  );
}
