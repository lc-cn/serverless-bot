import { getLocale, getTranslations } from 'next-intl/server';
import { Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { listOwnBots } from '@/lib/billing/bot-pauses';
import { getUserActivePlan, reminderStage } from '@/lib/billing/plan';
import { hasPermission } from '@/lib/persistence';

/** 付费版快到期、刚到期，或者有机器人因此暂停时的提醒；平时不显示 */
export async function PlanNotice({ user, choose = false }: { user: { id: string; permissions?: string[] }; /** 当前页面上就能选保留哪几个 */ choose?: boolean }) {
  if (hasPermission(user.permissions ?? [], ['system:platform_settings'])) return null;
  // 读不出来时不影响页面
  const plan = await getUserActivePlan(user.id).catch(() => null);
  if (!plan || plan.stage === 'free') return null;
  const paused = plan.stage === 'expired' ? (await listOwnBots(user.id)).filter((b) => b.paused).length : 0;
  const stage = reminderStage(plan);
  if (!stage && paused === 0) return null;

  const [t, locale] = await Promise.all([getTranslations('PlanNotice'), getLocale()]);
  const day = (at: number | null) =>
    at === null ? '' : new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', timeZone: locale === 'zh-CN' ? 'Asia/Shanghai' : 'UTC' }).format(at);
  const text = paused > 0 ? t('paused', { count: paused }) : t(stage === 'ended' ? 'ended' : 'soon', { date: day(plan.endedAt ?? plan.expiresAt), until: day(plan.graceEndsAt) });

  return (
    <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm" role="status">
      <Clock className="size-5 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 basis-56">{text}</p>
      <div className="flex flex-wrap gap-2">
        {paused > 0 && !choose ? (
          <Button asChild size="sm" variant="outline">
            <Link href="/billing">{t('choose')}</Link>
          </Button>
        ) : null}
        <Button asChild size="sm">
          <Link href="/pricing">{t('renew')}</Link>
        </Button>
      </div>
    </Card>
  );
}
