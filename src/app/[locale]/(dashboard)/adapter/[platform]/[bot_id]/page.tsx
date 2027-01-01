import { getLocale } from 'next-intl/server';
import { BotHomeClient } from '@/components/bot/bot-home-client';
import { SharedBot } from '@/components/bot/shared-bot';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { adapterRegistry } from '@/core';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { getAccessibleBot, requireAuth } from '@/lib/auth/permissions';
import { getBotSettings, isBotPaused } from '@/lib/bots/bot-settings';
import { isMember } from '@/lib/bots/members';
import { listBotItems } from '@/lib/bots/bot-list';
import { isAnyOn } from '@/lib/groups/settings';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { listBotCanvases } from '@/lib/canvas/store';
import { getSmtpReadyError } from '@/lib/mail/smtp';
import { listNotices } from '@/lib/notices/store';
import { hasAnyPermission, storage } from '@/lib/persistence';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

interface BotPageProps {
  params: Promise<{ platform: string; bot_id: string }>;
}

export default async function BotPage({ params }: BotPageProps) {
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
  const [[item], replyOptions, canvases, auth, tasks, settings, own, groupsOn, notices] = await Promise.all([
    listBotItems([bot], await getLocale()),
    getReplyOptions(user),
    // 升级后还没更新数据库时没有这张表，页面照常打开
    listBotCanvases(bot.id).catch(() => []),
    getAuthSettings(),
    storage.listScheduledTasksForUser(user.id),
    getBotSettings(bot.id).catch(() => null),
    storage.getBots(user.id),
    isAnyOn(bot.id),
    listNotices(user.id).catch(() => []),
  ]);
  const adapter = adapterRegistry.get(platform);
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
      // 和自动消息页面上列出来的一致：在画布里搭的、到点开始的也算
      schedules={[...tasks, ...notices].filter((x) => x.botId === bot.id).length + (bot.ownerId === user.id ? canvases.filter((c) => c.event === 'time').length : 0)}
      mailReady={!getSmtpReadyError(auth)}
      canEdit={canEdit}
      canEditReplies={canEdit && bot.ownerId === user.id && can('flows:update', 'flows:manage')}
      canDelete={can('bots:delete', 'bots:manage')}
      canInvite={canEdit && bot.ownerId === user.id}
      others={own.filter((b) => b.id !== bot.id).map(({ id, name, platform }) => ({ id, name, platform }))}
      uses={settings?.uses ?? []}
      groupsOn={groupsOn}
      isOwner={bot.ownerId === user.id}
      untold={canEdit && settings !== null && !settings.notifyTo && !settings.notifyUrl}
    />
  );
}
