import { getLocale, getFormatter, getTranslations } from 'next-intl/server';
import { ChevronRight, CircleAlert, MessageCircleReply, MessagesSquare, Plus, Reply } from 'lucide-react';
import { AddBot } from '@/components/bot/add-bot';
import { AutoRefresh } from '@/components/bot/auto-refresh';
import { BotCard } from '@/components/bot/bot-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, PageHeader, StatCard, StatGrid } from '@/components/ui/page';
import { ShortTime } from '@/components/ui/short-time';
import { adapterRegistry } from '@/core';
import { cn } from '@/lib/shared/utils';
import { Link } from '@/i18n/navigation';
import { listAccessibleBots, requireAuth } from '@/lib/auth/permissions';
import { listAddBotPlatforms } from '@/lib/bots/add-bot-platforms';
import { listBotItems, type BotListItem } from '@/lib/bots/bot-list';
import { hasAnyPermission } from '@/lib/persistence';
import '@/adapters';

const SHOWN_WAITING = 5;

/** 我的机器人 */
export default async function DashboardPage() {
  const { user } = await requireAuth();
  const t = await getTranslations('DashboardPage');
  const bots = await listAccessibleBots();
  const can = (...permissions: string[]) => hasAnyPermission(user.permissions || [], permissions);
  const canCreate = can('bots:create', 'bots:manage');

  // 还没有机器人时，首页就是添加机器人
  if (bots.length === 0) {
    return canCreate ? <AddBot platforms={listAddBotPlatforms()} /> : <EmptyState title={t('emptyReadOnly')} />;
  }

  const format = await getFormatter();
  const items = await listBotItems(bots, await getLocale());
  const week = (key: keyof BotListItem['week']) => items.reduce((sum, bot) => sum + bot.week[key], 0);
  const waiting = items
    .flatMap((bot) => bot.waiting.map((thread) => ({ bot, thread })))
    .sort((a, b) => b.thread.last.at - a.thread.last.at);
  const received = week('received');
  const replied = week('replied');

  return (
    <div className="flex flex-col gap-6">
      <AutoRefresh />
      <PageHeader
        className="page-hero max-md:-order-2"
        title={t('title')}
        description={t('description')}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/adapter/new">
                <Plus aria-hidden />
                {t('add')}
              </Link>
            </Button>
          ) : undefined
        }
      />

      {received > 0 ? (
        <StatGrid label={t('week')}>
          <StatCard icon={<MessagesSquare aria-hidden />} label={t('received')} value={format.number(received)} sub={t('week')} />
          <StatCard
            icon={<Reply aria-hidden />}
            label={t('replied')}
            value={format.number(replied)}
            sub={t('share', { value: format.number(replied / received, { style: 'percent' }) })}
          />
          <StatCard icon={<MessageCircleReply aria-hidden />} label={t('waiting')} value={format.number(waiting.length)} sub={t('waitingHint')} tone="warning" />
          <StatCard icon={<CircleAlert aria-hidden />} label={t('failed')} value={format.number(week('failed'))} sub={t('week')} tone="danger" />
        </StatGrid>
      ) : null}

      <div className={cn('flex flex-col gap-6 max-md:contents', waiting.length > 0 && '2xl:grid 2xl:grid-cols-[minmax(0,1fr)_26rem] 2xl:items-start 3xl:grid-cols-[minmax(0,1fr)_32rem]')}>
      {waiting.length > 0 ? (
        <Card className="gap-0 p-2 max-md:-order-1 2xl:order-last">
          <h2 className="px-3 pb-1 pt-2 text-base font-semibold">{t('waitingTitle')}</h2>
          <ul>
            {waiting.slice(0, SHOWN_WAITING).map(({ bot, thread }) => (
              <li key={`${bot.id}-${thread.id}`}>
                <Link
                  href={`/adapter/${bot.platform}/${bot.id}?tab=chat&with=${thread.type}:${encodeURIComponent(thread.id)}`}
                  className="flex min-h-12 items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="min-w-0 flex-1 md:max-2xl:flex md:max-2xl:items-center md:max-2xl:gap-3">
                    <span className="flex min-w-0 items-baseline gap-2 md:max-2xl:w-60 md:max-2xl:shrink-0">
                      <span className="truncate font-medium">{thread.name}</span>
                      {items.length > 1 ? <span className="truncate text-xs text-muted-foreground">{bot.name}</span> : null}
                    </span>
                    <span className="block min-w-0 flex-1 truncate text-muted-foreground">{thread.asked ?? thread.last.text}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 max-md:flex-col max-md:items-end max-md:gap-1 2xl:flex-col 2xl:items-end 2xl:gap-1">
                    <Badge variant={thread.waiting === 'failed' ? 'destructive' : 'warning'}>{t(`reason.${thread.waiting ?? 'new'}`)}</Badge>
                    <ShortTime value={thread.last.at} className="text-xs tabular-nums text-muted-foreground" />
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
          {waiting.length > SHOWN_WAITING ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">{t('waitingMore', { count: waiting.length - SHOWN_WAITING })}</p>
          ) : null}
        </Card>
      ) : null}

      <div className={cn('grid gap-4', items.length > 1 && 'md:grid-cols-2', items.length > 2 && (waiting.length > 0 ? 'min-[150rem]:grid-cols-3' : '2xl:grid-cols-3 min-[150rem]:grid-cols-4'))}>
        {items.map((bot) => (
          <BotCard
            key={bot.id}
            bot={bot}
            platformName={adapterRegistry.get(bot.platform)?.getInfo().name ?? bot.platform}
            canEdit={can('bots:update', 'bots:manage')}
          />
        ))}
      </div>
      </div>
    </div>
  );
}
