import { getLocale, getTranslations } from 'next-intl/server';
import { Plus } from 'lucide-react';
import { AddBot } from '@/components/bot/add-bot';
import { AutoRefresh } from '@/components/bot/auto-refresh';
import { BotCard } from '@/components/bot/bot-card';
import { ThreadList, type ListedThread } from '@/components/bot/thread-list';
import { PlanNotice } from '@/components/billing/plan-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState, PageHeader } from '@/components/ui/page';
import { adapterRegistry } from '@/core';
import { cn } from '@/lib/shared/utils';
import { Link } from '@/i18n/navigation';
import { listAccessibleBots, listSharedBots, requireAuth } from '@/lib/auth/permissions';
import { listAddBotPlatforms } from '@/lib/bots/add-bot-platforms';
import { listBotItems, RECENT, type BotListItem } from '@/lib/bots/bot-list';
import type { ChatThread } from '@/lib/chat/threads';
import { hasAnyPermission } from '@/lib/persistence';
import '@/adapters';

const SHOWN_WAITING = 5;

/** 我的机器人 */
export default async function DashboardPage() {
  const { user } = await requireAuth();
  const t = await getTranslations('DashboardPage');
  const [own, sharedBots] = await Promise.all([listAccessibleBots(), listSharedBots()]);
  const bots = [...own, ...sharedBots.filter((bot) => !own.some((x) => x.id === bot.id))];
  const shared = new Set(bots.slice(own.length).map((bot) => bot.id));
  const can = (...permissions: string[]) => hasAnyPermission(user.permissions || [], permissions);
  const canCreate = can('bots:create', 'bots:manage');

  // 还没有机器人时，首页就是添加机器人
  if (bots.length === 0) {
    return canCreate ? <AddBot platforms={await listAddBotPlatforms(user)} /> : <EmptyState title={t('emptyReadOnly')} />;
  }

  const items = await listBotItems(bots, await getLocale());
  const week = (key: keyof BotListItem['week']) => items.reduce((sum, bot) => sum + bot.week[key], 0);
  const platformOf = (platform: string) => adapterRegistry.get(platform)?.getInfo().name ?? platform;
  /** 会话旁边写是哪个机器人的；重名又不在同一个平台的，写平台才分得清 */
  const fromOf = (bot: BotListItem): ListedThread['from'] => {
    if (items.length === 1) return undefined;
    const same = items.filter((x) => x.name === bot.name);
    return same.length > 1 && same.every((x) => x === bot || x.platform !== bot.platform) ? { platform: platformOf(bot.platform) } : { name: bot.name };
  };
  const listed = (pick: (bot: BotListItem) => ChatThread[]) =>
    items.flatMap((bot) => pick(bot).map((thread) => ({ bot, from: fromOf(bot), thread }))).sort((a, b) => b.thread.last.at - a.thread.last.at);
  const waiting = listed((bot) => bot.waiting);
  const recent = listed((bot) => bot.recent).slice(0, RECENT);
  const received = week('received');

  return (
    <div className="flex flex-col gap-6 short:gap-3">
      <AutoRefresh />
      <PageHeader
        className="page-hero"
        title={t('title')}
        description={received > 0 ? t('summary', { received, replied: week('replied'), failed: week('failed') }) : t('description')}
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

      <PlanNotice user={user} />

      {/* 宽的时候机器人在左、会话在右；窄的时候依次是等你回复、机器人、最近的会话 */}
      <div className="grid items-start gap-4 min-[70rem]:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)] min-[70rem]:grid-rows-[auto_1fr]">
        {waiting.length > 0 ? (
          <section className="thread-panel min-w-0 rounded-2xl p-2 min-[70rem]:col-start-2">
            <h2 className="flex items-center gap-2 px-3 pb-1 pt-2 text-base font-semibold">
              {t('waitingTitle')}
              <Badge variant="warning">{waiting.length}</Badge>
            </h2>
            <ThreadList items={waiting.slice(0, SHOWN_WAITING)} />
            {waiting.length > SHOWN_WAITING ? <p className="px-3 py-2 text-xs text-muted-foreground">{t('waitingMore', { count: waiting.length - SHOWN_WAITING })}</p> : null}
          </section>
        ) : null}
        <div
          className={cn(
            'grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4 min-[70rem]:col-start-1 min-[70rem]:row-start-1 min-[70rem]:grid-cols-1',
            waiting.length > 0 && 'min-[70rem]:row-span-2',
          )}
        >
          {items.map((bot) => (
            <BotCard key={bot.id} bot={bot} platformName={platformOf(bot.platform)} canEdit={!shared.has(bot.id) && can('bots:update', 'bots:manage')} shared={shared.has(bot.id)} />
          ))}
        </div>
        <section className="thread-panel min-w-0 rounded-2xl p-2 min-[70rem]:col-start-2">
          <h2 className="px-3 pb-1 pt-2 text-base font-semibold">{t('recentTitle')}</h2>
          {recent.length > 0 ? <ThreadList items={recent} /> : <p className="px-3 py-12 text-center text-sm text-muted-foreground">{t(waiting.length > 0 ? 'recentNone' : 'recentEmpty')}</p>}
        </section>
      </div>
    </div>
  );
}
