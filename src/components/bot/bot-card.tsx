import { useTranslations } from 'next-intl';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, CircleAlert, MessageSquareText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/page';
import { ShortTime } from '@/components/ui/short-time';
import { Link } from '@/i18n/navigation';
import type { BotListItem } from '@/lib/bots/bot-list';
import { AutoReplySwitch } from './auto-reply-switch';
import { BotAvatar } from './bot-avatar';
import { usePlatformText } from './platform-text';

export const STATE_TONE = { on: 'ok', off: 'neutral', address: 'warn', silent: 'warn', stopped: 'warn' } as const;

/** 我的机器人里的一张卡片：在不在回、最近说了什么、今天的数字 */
export function BotCard({ bot, platformName: ownName, canEdit }: { bot: BotListItem; platformName: string; canEdit: boolean }) {
  const t = useTranslations('BotCard');
  const platformName = usePlatformText().name(bot.platform, ownName);
  const home = `/adapter/${bot.platform}/${bot.id}`;
  const { latest, day } = bot;
  // 还不能用的时候，只告诉他下一步做什么
  const todo = bot.state === 'on' || bot.state === 'off' ? null : bot.state;

  return (
    <article data-state={bot.state} className="console-bot-card">
      <div className="console-bot-card-main">
        <BotAvatar name={bot.name} platform={bot.platform} state={bot.state} />
        <div className="console-bot-card-info">
          <div className="console-bot-card-head">
            <div className="console-bot-card-title-group">
              {/* 整张卡片都能点 */}
              <Link href={home} className="console-bot-card-name after:absolute after:inset-0 after:rounded-[inherit]" title={bot.name}>
                {bot.name}
              </Link>
            </div>
            <div className="console-bot-card-head-actions relative z-[1] gap-3">
              <StatusBadge status={STATE_TONE[bot.state]}>{t(`state.${bot.state}`)}</StatusBadge>
              {canEdit && !todo ? <AutoReplySwitch bot={bot} on={bot.state === 'on'} waiting={bot.waiting.length} /> : null}
            </div>
          </div>
          {latest ? (
            <Link
              href={`${home}?tab=chat&with=${latest.type}:${encodeURIComponent(latest.id)}`}
              className="relative z-[1] flex min-w-0 items-center gap-2 rounded-md pt-2 text-sm text-muted-foreground hover:text-foreground"
            >
              <MessageSquareText className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t(latest.last.from === 'them' || latest.type === 'group' ? 'said' : 'replyTo', { name: latest.name, text: latest.last.text })}</span>
              <ShortTime value={latest.last.at} className="shrink-0 text-xs tabular-nums" />
            </Link>
          ) : (
            <p className="pt-2 text-sm text-muted-foreground">{t('noChats', { platform: platformName })}</p>
          )}
        </div>
      </div>

      {todo ? (
        <div className="console-bot-card-callout" data-tone="warn">
          <div className="console-bot-card-callout-body">
            <CircleAlert className="console-bot-card-callout-icon" aria-hidden />
            <span className="min-w-0">{t(`todo.${todo}`, { platform: platformName })}</span>
          </div>
          <Button asChild size="sm" variant="secondary" className="relative z-[1]">
            <Link href={home}>{t(`fix.${todo}`)}</Link>
          </Button>
        </div>
      ) : (
        <div className="console-bot-card-stats grid-cols-3">
          <div className="console-bot-card-stat-cell">
            <ArrowDownLeft className="console-bot-card-stat-icon" data-dir="received" aria-hidden />
            <span className="console-bot-card-stat-value">{day.received}</span>
            <span className="console-bot-card-stat-label">{t('received')}</span>
          </div>
          <div className="console-bot-card-stat-cell">
            <ArrowUpRight className="console-bot-card-stat-icon" data-dir="sent" aria-hidden />
            <span className="console-bot-card-stat-value">{day.replied}</span>
            <span className="console-bot-card-stat-label">{t('replied')}</span>
          </div>
          {day.failed > 0 ? (
            <Link href={`${home}?tab=log&show=failed`} className="console-bot-card-stat-cell relative z-[1] rounded-md text-destructive hover:underline">
              <CircleAlert className="size-3.5 shrink-0" aria-hidden />
              <span className="text-xs font-medium">{t('failed', { count: day.failed })}</span>
              <ChevronRight className="size-3 shrink-0" aria-hidden />
            </Link>
          ) : bot.waiting.length > 0 ? (
            <Link href={`${home}?tab=chat`} className="console-bot-card-stat-cell relative z-[1] rounded-md text-warning hover:underline">
              <span className="text-xs font-medium">{t('waiting', { count: bot.waiting.length })}</span>
              <ChevronRight className="size-3 shrink-0" aria-hidden />
            </Link>
          ) : (
            <div className="console-bot-card-stat-cell">
              <span className="console-bot-card-stat-label">{t('day')}</span>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
