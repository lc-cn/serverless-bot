import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageCrumb } from '@/components/layout/page-crumb';
import { NoticeEvents } from '@/components/notices/notice-events';
import { NoticeForm } from '@/components/notices/notice-form';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import { ScheduleRuns } from '@/components/schedule/schedule-runs';
import { PageHeader } from '@/components/ui/page';
import { requireAuth } from '@/lib/auth/permissions';
import { canSendImages } from '@/lib/bots/reply-images';
import { publicMessage, readMessageJob } from '@/lib/bots/scheduled-message';
import { isNoticeId } from '@/lib/notices/settings';
import { getNoticeForUser, publicNotice } from '@/lib/notices/store';
import { storage } from '@/lib/persistence';
import { isBotOn } from '@/lib/bots/is-bot-on';

const BotCrumb = ({ bot }: { bot?: { id: string; platform: string; name: string } }) => (bot ? <PageCrumb label={bot.name} href={`/adapter/${bot.platform}/${bot.id}`} /> : null);

/** 自动消息和定时消息在同一个地方改 */
async function EditNotice({ id, userId }: { id: string; userId: string }) {
  const notice = await getNoticeForUser(id, userId).catch(() => null);
  if (!notice) notFound();
  const t = await getTranslations('Notices');
  const bots = (await storage.getBots(userId)).filter((b) => b.ownerId === userId && (isBotOn(b) || b.id === notice.botId));
  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <BotCrumb bot={bots.find((b) => b.id === notice.botId)} />
      <PageHeader title={t('edit')} />
      <NoticeForm kind={notice.kind} notice={publicNotice(notice)} bots={bots.map(({ id: botId, name, platform }) => ({ id: botId, name, platform }))} />
      <NoticeEvents noticeId={id} />
    </div>
  );
}

export default async function EditSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireAuth();
  const { id } = await params;
  if (isNoticeId(id)) return <EditNotice id={id} userId={user.id} />;
  const task = await storage.getScheduledTaskForUser(id, user.id);
  if (!task) notFound();

  const t = await getTranslations('Dashboard.schedule');
  const [job, bots] = await Promise.all([storage.getJobForUser(task.jobId, user.id), storage.getBots(user.id)]);
  // 停用的机器人不能选，除非这条本来就用它
  const usable = bots.filter((b) => isBotOn(b) || b.id === task.botId);
  return (
    <div className="mx-auto max-w-3xl space-y-6 xl:max-w-6xl">
      <BotCrumb bot={bots.find((b) => b.id === task.botId)} />
      <PageHeader title={t('editTask')} />
      <ScheduleForm
        task={{ ...task, message: publicMessage(readMessageJob(job)) }}
        jobName={job?.name}
        canUseImages={await canSendImages()}
        bots={usable.map(({ id: botId, name, platform }) => ({ id: botId, name, platform }))}
      />
      <ScheduleRuns taskId={task.id} zone={task.timezone} />
    </div>
  );
}
