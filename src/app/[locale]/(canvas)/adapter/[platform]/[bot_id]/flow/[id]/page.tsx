import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { isLive } from '@/lib/bots/discord-socket';
import { BotNotFound } from '@/components/bot/bot-not-found';
import { CanvasEditor } from '@/components/canvas/canvas-editor';
import { getAccessibleBot, requireAuth } from '@/lib/auth/permissions';
import { listAutoReplies } from '@/lib/bots/auto-reply';
import { DEFAULT_BOT_SETTINGS, getBotSettings } from '@/lib/bots/bot-settings';
import { getReplyOptions } from '@/lib/bots/reply-options';
import { getCanvas } from '@/lib/canvas/store';
import { cardOfTemplate } from '@/lib/groups/cards';
import { isAnyOn } from '@/lib/groups/settings';
import { hasAnyPermission } from '@/lib/persistence';
import { isBotOn } from '@/lib/bots/is-bot-on';

interface FlowPageProps {
  params: Promise<{ platform: string; bot_id: string; id: string }>;
  searchParams: Promise<{ use?: string }>;
}

/** 全屏的画布；id 为 new 时新建 */
export default async function FlowPage({ params, searchParams }: FlowPageProps) {
  const { platform, bot_id, id } = await params;
  const { user } = await requireAuth();
  const bot = await getAccessibleBot(bot_id);
  const can = (...permissions: string[]) => hasAnyPermission(user.permissions || [], permissions);
  if (
    !bot ||
    bot.platform !== platform ||
    bot.ownerId !== user.id ||
    !can('bots:update', 'bots:manage', 'adapters:manage') ||
    !can('flows:update', 'flows:manage')
  ) {
    return <BotNotFound />;
  }
  const canvas = id === 'new' ? null : await getCanvas(id, bot.id);
  if (id !== 'new' && canvas?.ownerId !== user.id) return <BotNotFound />;

  const settings = await getBotSettings(bot.id).catch(() => DEFAULT_BOT_SETTINGS);
  const managesGroups = settings.uses.includes('groups') || (await isAnyOn(bot.id));
  const { use } = await searchParams;
  // 管理群的机器人，这几件事在群管理的卡片里做
  const card = !canvas && managesGroups && use ? cardOfTemplate(platform, use) : undefined;
  if (card) redirect({ href: `/adapter/${platform}/${bot.id}?tab=groups&card=${card}`, locale: await getLocale() });

  const usual = (await listAutoReplies(bot)).find((r) => r.kind === 'ai' && r.enabled && r.words.length === 0 && r.where === 'all');

  return (
    <CanvasEditor
      key={id}
      bot={{ id: bot.id, platform, live: isLive(bot), paused: !isBotOn(bot) || settings.paused }}
      saved={canvas ? { id: canvas.id, name: canvas.name, enabled: canvas.enabled, graph: canvas.graph } : undefined}
      use={use}
      managesGroups={managesGroups}
      options={await getReplyOptions(user)}
      usualPrompt={usual?.kind === 'ai' ? usual.prompt : undefined}
    />
  );
}
