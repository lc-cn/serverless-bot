import { Suspense } from 'react';
import { getLocale, getTranslations } from 'next-intl/server';
import { Plus } from 'lucide-react';
import { SectionHead } from '@/components/bot/bot-nav';
import { AutoMessages } from '@/components/schedule/auto-messages';
import { Button } from '@/components/ui/button';
import { LoadingBlock } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { listAutoReplies } from '@/lib/bots/auto-reply';
import { BotHomeClient } from '@/components/bot/bot-home-client';
import { SharedBot } from '@/components/bot/shared-bot';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { adapterRegistry } from '@/core';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { getAccessibleBot, requireAuth } from '@/lib/auth/permissions';
import { getBotSettings, isBotPaused } from '@/lib/bots/bot-settings';
import { isMember } from '@/lib/bots/members';
import { ownerPlace } from '@/lib/bots/owner-place';
import { listBotItems } from '@/lib/bots/bot-list';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { listBotCanvases } from '@/lib/canvas/store';
import { getSmtpReadyError } from '@/lib/mail/smtp';
import { hasAnyPermission, storage } from '@/lib/persistence';
import { orMissing, personOfOwner, stillTheirs } from '@/lib/assistant/people';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

interface BotPageProps {
  params: Promise<{ platform: string; bot_id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function BotPage({ params, searchParams }: BotPageProps) {
  const { platform, bot_id } = await params;
  const { user } = await requireAuth();
  const bot = await getAccessibleBot(bot_id);
  if (!bot) {
    // 别人请我一起接待的，只给会话，机器人的设置和密钥都不带到页面上
    const shared = (await isMember(bot_id, user.id)) ? await storage.getBot(bot_id) : null;
    if (shared?.platform !== platform) return <BotNotFound />;
    return <SharedBot bot={{ id: shared.id, platform, name: shared.name }} paused={!isBotOn(shared) || (await isBotPaused(shared.id))} me={user.id} />;
  }
  if (bot.platform !== platform) return <BotNotFound />;

  const can = (...permissions: string[]) => hasAnyPermission(user.permissions || [], permissions);
  const canEdit = can('bots:update', 'bots:manage', 'adapters:manage');
  const [[item], replyOptions, canvases, auth, settings, own, replies] = await Promise.all([
    listBotItems([bot], await getLocale()),
    getReplyOptions(user),
    // 升级后还没更新数据库时没有这张表，页面照常打开
    listBotCanvases(bot.id).catch(() => []),
    getAuthSettings(),
    getBotSettings(bot.id).catch(() => null),
    storage.getBots(user.id),
    bot.ownerId ? listAutoReplies(bot).catch(() => []) : [],
  ]);
  const adapter = adapterRegistry.get(platform);
  const working = replies.filter((x) => x.enabled);
  const usual = working.find((x) => x.kind !== 'advanced' && x.words.length === 0 && x.where === 'all');
  const t = await getTranslations('Dashboard.schedule');
  const isOwner = bot.ownerId === user.id;
  // 查起来比别的都多，点到这一页时才查
  const auto = isOwner && (await searchParams).tab === 'auto' && (
    <>
      <SectionHead title={t('title')} hint={t('description')}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {own.length > 1 ? (
            <Link href="/schedule" className="text-sm text-brand underline-offset-4 hover:underline">
              {t('showAll')}
            </Link>
          ) : null}
          <Button asChild>
            <Link href={`/schedule/new?bot=${encodeURIComponent(bot.id)}`}>
              <Plus aria-hidden />
              {t('newTask')}
            </Link>
          </Button>
        </div>
      </SectionHead>
      <Suspense fallback={<LoadingBlock label={t('title')} lines={4} />}>
        <AutoMessages userId={user.id} botId={bot.id} />
      </Suspense>
    </>
  );
  const person = isOwner && item.does.assistant ? await orMissing(personOfOwner(bot.id, user.id), null) : null;
  const untold = canEdit && settings !== null && !settings.notifyUrl && (await ownerPlace(bot.id, settings).catch(() => null)) === null;
  const showToken = platform === 'wechat_mp' && canEdit && item.state === 'address' && typeof bot.config.token === 'string';

  return (
    <BotHomeClient
      bot={toPublicBot(bot)}
      item={item}
      platformName={adapter?.getInfo().name ?? platform}
      fields={adapter?.getBotConfigUISchema().fields ?? []}
      token={showToken ? (bot.config.token as string) : undefined}
      replyOptions={replyOptions}
      flows={canvases.map(({ id, name, enabled, graph }) => ({ id, name, enabled, graph }))}
      usual={{
        kind: usual && usual.kind !== 'advanced' ? usual.kind : null,
        special: working.filter((x) => x !== usual).length + canvases.filter((x) => x.enabled && x.event !== 'time').length,
      }}
      auto={auto}
      isOwner={isOwner}
      uses={settings?.uses ?? []}
      assistantReady={person !== null && person.agreedAt !== null && stillTheirs(person, bot)}
      mailReady={!getSmtpReadyError(auth)}
      canEdit={canEdit}
      canEditReplies={canEdit && bot.ownerId === user.id && can('flows:update', 'flows:manage')}
      canDelete={can('bots:delete', 'bots:manage')}
      canInvite={canEdit && bot.ownerId === user.id}
      others={own.filter((b) => b.id !== bot.id).map(({ id, name, platform }) => ({ id, name, platform }))}
      untold={untold}
    />
  );
}
