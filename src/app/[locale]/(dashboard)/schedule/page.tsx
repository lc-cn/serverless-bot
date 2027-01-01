import { getTranslations } from 'next-intl/server';
import { ChevronRight, Plus } from 'lucide-react';
import { ScheduleList, type ScheduleRow } from '@/components/schedule/schedule-list';
import { NoticeList, type NoticeRow } from '@/components/notices/notice-list';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { publicMessage, readMessageJob } from '@/lib/bots/scheduled-message';
import { startOf, stepsOf } from '@/lib/canvas/graph';
import { listOwnerCanvases } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import { isBotPaused } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { resendable } from '@/lib/notices/outbox';
import { listOptedOut } from '@/lib/notices/opt-outs';
import { describeRuns, listResults } from '@/lib/notices/results';
import { isNoticeReady } from '@/lib/notices/settings';
import { listNotices, listStates, publicNotice } from '@/lib/notices/store';
import { nextRunAt } from '@/lib/runtime/cron-due';
import { toCron } from '@/lib/shared/schedule-time';
import { NOTICE_EXAMPLES, SCHEDULE_EXAMPLES } from '@/lib/shared/schedule-examples';

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ bot?: string }> }) {
  const { user } = await requireAuth();
  const { bot: wanted } = await searchParams;
  const t = await getTranslations('Dashboard.schedule');
  const n = await getTranslations('Notices.examples');
  const [tasks, jobs, bots, canvases, runs] = await Promise.all([
    storage.listScheduledTasksForUser(user.id),
    storage.listJobsForUser(user.id),
    storage.getBots(user.id),
    listOwnerCanvases(user.id),
    storage.listLatestTaskRuns(user.id).then(describeRuns),
  ]);
  const botIds = bots.map((b) => b.id);
  // 刚升级、还没执行数据库迁移时没有这张表
  const [notices, results, states, resend, lateCanvases, paused] = await Promise.all([
    listNotices(user.id).catch(() => []),
    listResults(botIds).catch(() => null),
    listStates(user.id).catch(() => null),
    resendable('schedule', botIds).catch(() => null),
    resendable('canvas', botIds).catch(() => null),
    Promise.all(bots.map(async (b) => (!isBotOn(b) || (await isBotPaused(b.id)) ? b.id : ''))).then((ids) => new Set(ids)),
  ]);
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const botOf = new Map(bots.map((b) => [b.id, b]));
  /** 从机器人页面进来时只看它的 */
  const only = wanted ? botOf.get(wanted) : undefined;
  const ofBot = (x: { botId: string }) => !only || x.botId === only.id;
  const withBot = (query: string) => `/schedule/new?${new URLSearchParams([...new URLSearchParams(query), ...(only ? [['bot', only.id]] : [])])}`;
  const now = new Date().getTime();
  const rows: ScheduleRow[] = tasks.filter(ofBot).map((task) => ({
    ...task,
    message: publicMessage(readMessageJob(jobOf.get(task.jobId))),
    jobName: jobOf.get(task.jobId)?.name ?? task.name,
    botName: botOf.get(task.botId)?.name ?? task.botId,
    platform: botOf.get(task.botId)?.platform ?? '',
    nextRunAt: nextRunAt(task.cronExpr, task.timezone, now),
    last: runs.get(task.id),
    canResend: resend?.has(task.id),
    botOff: paused.has(task.botId),
  }));
  // 在画布里搭的、到点开始的流程也列在这里
  for (const { id, botId, name, enabled, event, graph, lastRunAt } of canvases.filter(ofBot)) {
    if (event !== 'time') continue;
    const { at, timezone, to } = startOf(graph).data;
    const steps = stepsOf(graph);
    const only = steps.length === 1 && steps[0].kind === 'reply' ? steps[0].texts[0] : null;
    const cronExpr = toCron(at);
    const late = lateCanvases?.get(id);
    rows.push({
      id,
      botId,
      enabled,
      cronExpr,
      timezone,
      canvas: true,
      message: { targets: [to], text: only || t('runsJob', { name }) },
      jobName: name,
      botName: botOf.get(botId)?.name ?? botId,
      platform: botOf.get(botId)?.platform ?? '',
      nextRunAt: nextRunAt(cronExpr, timezone, now),
      lastRunAt,
      // 晚了没发的才有；往前推和记下来用的是同一次检查，后来又正常运行过的不算
      last: late && lastRunAt !== null && late.at >= lastRunAt ? { at: late.at, outcome: 'late' } : undefined,
      canResend: Boolean(late && lastRunAt !== null && late.at >= lastRunAt),
      botOff: paused.has(botId),
    });
  }
  const optedOut = await listOptedOut([...notices, ...rows.map((r) => ({ id: r.id, botId: r.botId, targets: r.message?.targets ?? [] }))]).catch(() => null);
  for (const row of rows) row.optedOut = optedOut?.get(row.id);
  const noticeRows: NoticeRow[] = notices.filter(ofBot).map((x) => ({ ...publicNotice(x), botName: botOf.get(x.botId)?.name ?? x.botId, botOff: paused.has(x.botId), last: results?.get(x.id), state: states?.get(x.id), optedOut: optedOut?.get(x.id) }));
  const examples = [
    ...NOTICE_EXAMPLES.filter((x) => isNoticeReady(x.kind)).map(({ key }) => ({ key, title: n(`${key}.title`), hint: n(`${key}.hint`) })),
    { key: 'morning', title: n('daily.title'), hint: n('daily.hint') },
    // 别的来源还没开放时，多给几个到点发的
    ...SCHEDULE_EXAMPLES.filter((x) => x.key !== 'morning').map(({ key }) => ({ key, title: t(`examples.${key}.title`), hint: t(`examples.${key}.text`) })),
  ].slice(0, 4);
  const newTask = (
    <Button asChild>
      <Link href={withBot('')}>
        <Plus aria-hidden />
        {t('newTask')}
      </Link>
    </Button>
  );
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} actions={bots.length > 0 ? newTask : undefined} />
      {only ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="min-w-0 break-words">{t('onlyBot', { name: only.name })}</span>
          <Link href="/schedule" className="text-brand underline-offset-4 hover:underline">
            {t('showAll')}
          </Link>
        </p>
      ) : null}
      {noticeRows.length > 0 ? <NoticeList notices={noticeRows} /> : null}
      {rows.length > 0 ? (
        <ScheduleList tasks={rows} />
      ) : noticeRows.length > 0 ? null : bots.length === 0 ? (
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
            <h2 className="text-base font-semibold">{only ? t('botEmpty', { name: only.name }) : t('emptyTitle')}</h2>
            <p className="text-sm text-muted-foreground">{t('emptyHint')}</p>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {examples.map(({ key, title, hint }) => (
              <li key={key}>
                <Link
                  href={withBot(`example=${key}`)}
                  className="flex h-full items-center gap-3 rounded-xl border border-border bg-sunken p-4 text-sm transition-colors hover:border-primary-line focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block font-medium">{title}</span>
                    <span className="block text-xs text-muted-foreground">{hint}</span>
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
