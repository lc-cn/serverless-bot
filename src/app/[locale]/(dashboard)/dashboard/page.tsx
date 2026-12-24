import type { ComponentType } from 'react';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { FailureNotice } from '@/components/bot/failure-notice';
import { getLastFailure } from '@/lib/bots/failure-alert';
import { getRunLog } from '@/lib/kv/run-log';
import { hasPermission, storage } from '@/lib/persistence';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  ArrowRight,
  Bot,
  Briefcase,
  Clock,
  Sparkles,
  Workflow,
  Zap,
} from 'lucide-react';
import { RunLogList } from '@/components/bot/run-log-list';
import { ServerOverviewSection } from '@/components/dashboard/server-overview-section';

function StatLinkCard({
  href,
  title,
  description,
  value,
  sub,
  linkLabel,
  icon: Icon,
}: {
  href: string;
  title: string;
  description: string;
  value: number;
  sub?: string;
  linkLabel: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}) {
  return (
    <Card className="group relative overflow-hidden transition-shadow hover:shadow-surface-md">
      <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle className="text-sm font-medium leading-none">{title}</CardTitle>
          <CardDescription className="hidden text-xs sm:block">{description}</CardDescription>
        </div>
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <Icon className="size-4" aria-hidden />
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-3xl font-bold tabular-nums tracking-tight">{value}</p>
        {sub ? <p className="mt-1 text-xs text-muted-foreground">{sub}</p> : null}
        <Link
          href={href}
          className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          {linkLabel}
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </CardContent>
    </Card>
  );
}

export default async function DashboardPage() {
  const session = await requireAuth();
  const userId = session.user.id;

  const t = await getTranslations('DashboardPage');

  const [bots, flows, triggers, jobs, schedules, agents] = await Promise.all([
    storage.getBots(userId),
    storage.listFlowsForUser(userId),
    storage.listTriggersForUser(userId),
    // 系统预置的流水线不算在自己名下
    storage.listJobsForUser(userId).then((all) => all.filter((j) => j.ownerId === userId)),
    storage.listScheduledTasksForUser(userId),
    storage.getLlmAgentsByOwner(userId),
  ]);

  const flowsOn = flows.filter((f) => f.enabled).length;
  const triggersOn = triggers.filter((x) => x.enabled).length;
  const botsOn = bots.filter((b) => b.enabled).length;
  const schedOn = schedules.filter((s) => s.enabled).length;
  const jobsOn = jobs.filter((j) => j.enabled).length;

  const failures = (
    await Promise.all(bots.map(async (bot) => ({ bot, failure: await getLastFailure(bot.id).catch(() => null) })))
  ).flatMap(({ bot, failure }) => (failure ? [{ bot, failure }] : []));
  const activity = await getRunLog(bots, 8).catch((e) => {
    // 运行记录在 KV 里，读不到时不影响仪表盘其他内容
    console.error('[dashboard] run log unavailable', e);
    return null;
  });
  const canSeeServer = hasPermission(session.user.permissions || [], ['system:platform_settings']);

  const linkLabel = t('cardLink');

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t('title')}</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">{t('subtitle')}</p>
      </div>

      {bots.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{t('startTitle')}</CardTitle>
            <CardDescription>{t('startDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href="/onboarding">{t('startCta')}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {failures.map(({ bot, failure }) => (
        <FailureNotice key={bot.id} bot={bot} failure={failure} />
      ))}

      {bots.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{t('activityTitle')}</CardTitle>
            <CardDescription>{t('activityDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {activity ? (
              <RunLogList entries={activity} showBot />
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('activityFailed')}</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="dash-stats-heading">
        <h2 id="dash-stats-heading" className="sr-only">
          {t('statsHeading')}
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
          <StatLinkCard
            href="/adapter"
            title={t('cardBotsTitle')}
            description={t('cardBotsDesc')}
            value={bots.length}
            sub={t('cardBotsSub', { on: botsOn, total: bots.length })}
            linkLabel={linkLabel}
            icon={Bot}
          />
          <StatLinkCard
            href="/flow"
            title={t('cardFlowsTitle')}
            description={t('cardFlowsDesc')}
            value={flows.length}
            sub={t('cardFlowsSub', { on: flowsOn, total: flows.length })}
            linkLabel={linkLabel}
            icon={Workflow}
          />
          <StatLinkCard
            href="/trigger"
            title={t('cardTriggersTitle')}
            description={t('cardTriggersDesc')}
            value={triggers.length}
            sub={t('cardTriggersSub', { on: triggersOn, total: triggers.length })}
            linkLabel={linkLabel}
            icon={Zap}
          />
          <StatLinkCard
            href="/job"
            title={t('cardJobsTitle')}
            description={t('cardJobsDesc')}
            value={jobs.length}
            sub={t('cardJobsSub', { on: jobsOn, total: jobs.length })}
            linkLabel={linkLabel}
            icon={Briefcase}
          />
          <StatLinkCard
            href="/schedule"
            title={t('cardSchedulesTitle')}
            description={t('cardSchedulesDesc')}
            value={schedules.length}
            sub={t('cardSchedulesSub', { on: schedOn, total: schedules.length })}
            linkLabel={linkLabel}
            icon={Clock}
          />
          <StatLinkCard
            href="/agents"
            title={t('cardAgentsTitle')}
            description={t('cardAgentsDesc')}
            value={agents.length}
            linkLabel={linkLabel}
            icon={Sparkles}
          />
        </div>
      </section>

      <section className="flex flex-wrap gap-3">
        <Button asChild variant="outline" size="sm">
          <Link href="/chat">{t('quickSandbox')}</Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/docs">{t('quickDocs')}</Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/onboarding">{t('quickOnboarding')}</Link>
        </Button>
      </section>

      {canSeeServer ? <ServerOverviewSection /> : null}
    </div>
  );
}
