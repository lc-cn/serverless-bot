import { getTranslations } from 'next-intl/server';
import { ChevronRight, Plus } from 'lucide-react';
import { AddBot } from '@/components/bot/add-bot';
import { FailureNotice } from '@/components/bot/failure-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { adapterRegistry } from '@/core';
import { Link } from '@/i18n/navigation';
import { listAccessibleBots, requireAuth } from '@/lib/auth/permissions';
import { listAddBotPlatforms } from '@/lib/bots/add-bot-platforms';
import { listBotItems } from '@/lib/bots/bot-list';
import { hasAnyPermission } from '@/lib/persistence';
import '@/adapters';

const VARIANT = { on: 'success', off: 'secondary', address: 'warning', silent: 'warning' } as const;

/** 我的机器人 */
export default async function DashboardPage() {
  const { user } = await requireAuth();
  const t = await getTranslations('DashboardPage');
  const bots = await listAccessibleBots();
  const canCreate = hasAnyPermission(user.permissions || [], ['bots:create', 'bots:manage']);

  // 还没有机器人时，首页就是添加机器人
  if (bots.length === 0) {
    return canCreate ? (
      <AddBot platforms={listAddBotPlatforms()} />
    ) : (
      <p className="py-12 text-center text-muted-foreground">{t('emptyReadOnly')}</p>
    );
  }

  const items = await listBotItems(bots);
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        {canCreate ? (
          <Button asChild>
            <Link href="/adapter/new">
              <Plus aria-hidden />
              {t('add')}
            </Link>
          </Button>
        ) : null}
      </div>

      {items.map((bot) => (bot.failure ? <FailureNotice key={bot.id} bot={bot} failure={bot.failure} /> : null))}

      <Card className="overflow-hidden p-0">
        <ul className="divide-y divide-border">
          {items.map((bot) => {
            const platform = adapterRegistry.get(bot.platform)?.getInfo().name ?? bot.platform;
            return (
              <li key={bot.id}>
                <Link
                  href={`/adapter/${bot.platform}/${bot.id}`}
                  className="flex items-center gap-4 px-5 py-4 outline-none transition-colors hover:bg-muted focus-visible:bg-muted sm:px-6"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-base font-semibold">{bot.name}</span>
                    <span className="block text-sm text-muted-foreground">
                      {bot.state === 'on' ? t('replied', { platform, count: bot.repliedToday }) : bot.name === platform ? null : platform}
                    </span>
                  </span>
                  <Badge variant={VARIANT[bot.state]}>{t(`state.${bot.state}`)}</Badge>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
