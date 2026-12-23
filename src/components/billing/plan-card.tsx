import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getPurchaseUrl } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';
import { getPaidLimits, getPlanExpiresAt } from '@/lib/billing/plan';
import { storage } from '@/lib/persistence';
import type { OwnedResource } from '@/lib/persistence/data';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { UserLimitKey } from '@/lib/security/user-limit-keys';

const COUNTS: [OwnedResource, UserLimitKey][] = [
  ['bots', 'maxBotsPerUser'],
  ['flows', 'maxFlowsPerUser'],
  ['triggers', 'maxTriggersPerUser'],
  ['jobs', 'maxJobsPerUser'],
  ['scheduled_tasks', 'maxScheduledTasksPerUser'],
];
const RATES: UserLimitKey[] = [
  'callApiPerMinutePerUser',
  'aiRequestsPerMinutePerUser',
  'botActionsPerMinutePerUser',
];

/** 当前套餐、用量和购买入口；没有启用 AccessHub 时不显示 */
export async function PlanCard({ userId, linked }: { userId: string; linked: boolean }) {
  const settings = await getAccessHubSettings();
  if (!settings.enabled) return null;

  const [t, tp, locale, expiresAt, paidLimits, free, purchaseUrl, used] = await Promise.all([
    getTranslations('PlanCard'),
    getTranslations('PlatformSettingsPage'),
    getLocale(),
    getPlanExpiresAt(userId),
    getPaidLimits(userId),
    getPlatformSettings(),
    getPurchaseUrl(),
    Promise.all(COUNTS.map(([resource]) => storage.countOwned(resource, userId))),
  ]);
  const paid = paidLimits !== null;
  const limits = paidLimits ?? free;
  const max = (key: UserLimitKey) => (limits[key] === 0 ? t('unlimited') : String(limits[key]));
  const date =
    expiresAt !== null &&
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: locale === 'zh-CN' ? 'Asia/Shanghai' : 'UTC',
      timeZoneName: 'short',
    }).format(expiresAt);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('title')}
          <Badge variant={paid ? 'default' : 'secondary'}>{t(paid ? 'paid' : 'free')}</Badge>
        </CardTitle>
        <CardDescription>
          {date ? t(paid ? 'expiresAt' : 'expiredAt', { date }) : t('freeDesc')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          {COUNTS.map(([, key], i) => (
            <div key={key} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{tp(key)}</dt>
              <dd className="tabular-nums">
                {used[i]} / {max(key)}
              </dd>
            </div>
          ))}
          {RATES.map((key) => (
            <div key={key} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{tp(key)}</dt>
              <dd className="shrink-0 tabular-nums">{max(key)}</dd>
            </div>
          ))}
        </dl>
        {!linked ? (
          <p className="text-sm text-muted-foreground">{t('linkFirst')}</p>
        ) : purchaseUrl ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild>
              <a href={purchaseUrl} target="_blank" rel="noopener noreferrer">
                {t(paid ? 'renew' : 'buy')}
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">{t('buyHint')}</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('noPurchaseUrl')}</p>
        )}
      </CardContent>
    </Card>
  );
}
