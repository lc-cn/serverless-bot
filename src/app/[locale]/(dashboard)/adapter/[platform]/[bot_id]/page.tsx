import { BotHomeClient, type BotTab } from '@/components/bot/bot-home-client';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { adapterRegistry } from '@/core';
import { getAccessibleBot, requireAuth } from '@/lib/auth/permissions';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { getBotStats, STATS_DAYS } from '@/lib/bots/bot-stats';
import { getLastFailure } from '@/lib/bots/failure-alert';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { isBotReached } from '@/lib/bots/webhook-seen';
import { listBotCanvases } from '@/lib/canvas/store';
import { hasAnyPermission } from '@/lib/persistence';
import '@/adapters';

interface BotPageProps {
  params: Promise<{ platform: string; bot_id: string }>;
  searchParams: Promise<{ tab?: string }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isTab = (tab: string | undefined): tab is BotTab => tab === 'chat' || tab === 'log' || tab === 'settings';

export default async function BotPage({ params, searchParams }: BotPageProps) {
  const { platform, bot_id } = await params;
  const { user } = await requireAuth();
  const bot = await getAccessibleBot(bot_id);
  if (!bot || bot.platform !== platform) return <BotNotFound />;

  const { tab } = await searchParams;
  const can = (...permissions: string[]) => hasAnyPermission(user.permissions || [], permissions);
  const canEdit = can('bots:update', 'bots:manage', 'adapters:manage');
  const received = async () => {
    const stats = await getBotStats(bot.id, Date.now() - STATS_DAYS * DAY_MS).catch(() => null);
    return stats?.slots.reduce((sum, s) => sum + s.received, 0) ?? 0;
  };
  const [reached, failure, replyOptions, canvases] = await Promise.all([
    platform === 'telegram' || received().then((n) => isBotReached(bot.id, n)),
    getLastFailure(bot.id).catch(() => null),
    getReplyOptions(user),
    // 升级后还没更新数据库时没有这张表，页面照常打开
    listBotCanvases(bot.id).catch(() => []),
  ]);
  const adapter = adapterRegistry.get(platform);
  const showToken = platform === 'wechat_mp' && canEdit && !reached && typeof bot.config.token === 'string';

  return (
    <BotHomeClient
      bot={toPublicBot(bot)}
      platformName={adapter?.getInfo().name ?? platform}
      fields={adapter?.getBotConfigUISchema().fields ?? []}
      reached={reached}
      token={showToken ? (bot.config.token as string) : undefined}
      failure={failure}
      replyOptions={replyOptions}
      flows={canvases.map(({ id, name, enabled, graph }) => ({ id, name, enabled, graph }))}
      canEdit={canEdit}
      canEditReplies={canEdit && bot.ownerId === user.id && can('flows:update', 'flows:manage')}
      canDelete={can('bots:delete', 'bots:manage')}
      initialTab={isTab(tab) ? tab : 'reply'}
    />
  );
}
