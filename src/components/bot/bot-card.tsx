import { useTranslations } from 'next-intl';
import { ChevronRight, CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import type { BotListItem } from '@/lib/bots/bot-list';
import { AutoReplySwitch } from './auto-reply-switch';
import { PlatformMark } from './platform-mark';
import { usePlatformText } from './platform-text';

export const STATE_TONE = { plan: 'warn', on: 'ok', off: 'neutral', address: 'warn', silent: 'warn', stopped: 'warn' } as const;
const TONE_TEXT = { ok: 'text-success', neutral: '', warn: 'text-warning' } as const;

/** 我的机器人里的一张卡片：哪个平台的谁，在不在回，近 24 小时的数字；还不能用时只说下一步 */
export function BotCard({ bot, platformName: ownName, canEdit, shared }: { bot: BotListItem; platformName: string; canEdit: boolean; /** 别人请我一起接待的 */ shared?: boolean }) {
  const t = useTranslations('BotCard');
  const platformName = usePlatformText().name(bot.platform, ownName);
  const home = `/adapter/${bot.platform}/${bot.id}`;
  const { day } = bot;
  const todo = shared || bot.state === 'on' || bot.state === 'off' ? null : bot.state;

  return (
    <article className="bot-card relative flex min-w-0 flex-col gap-3 rounded-2xl p-4 text-sm">
      <header className="flex items-center gap-3">
        <PlatformMark platform={bot.platform} className={bot.state === 'off' || bot.state === 'plan' ? 'opacity-60 grayscale' : undefined} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold" title={bot.name}>
            {/* 整张卡片都能点 */}
            <Link href={home} className="after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring">
              {bot.name}
            </Link>
          </h2>
          <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <span>{platformName}</span>
            <span className="size-[3px] rounded-full max-[22rem]:hidden bg-current opacity-60" aria-hidden />
            {shared ? <span>{t('shared')}</span> : <span className={TONE_TEXT[STATE_TONE[bot.state]]}>{t(`state.${bot.state}`)}</span>}
          </p>
        </div>
        {canEdit && !todo ? (
          <span className="relative z-[1] flex">
            <AutoReplySwitch bot={bot} on={bot.state === 'on'} waiting={bot.waiting.length} />
          </span>
        ) : null}
      </header>

      {todo ? (
        <Next text={t(`todo.${todo}`, { platform: platformName })} warn>
          <Link href={todo === 'plan' ? '/billing' : home}>{t(`fix.${todo}`)}</Link>
        </Next>
      ) : bot.quiet && bot.state === 'on' && !shared ? (
        <Next text={t('noChats')}>
          <Link href={home}>{t('try')}</Link>
        </Next>
      ) : (
        <p className="flex flex-wrap gap-x-3 tabular-nums text-muted-foreground">
          <span>{day.received > 0 || day.replied > 0 ? t.rich('day', { received: day.received, replied: day.replied, b: (x) => <b className="font-semibold text-foreground">{x}</b> }) : t('dayNone')}</span>
          {day.failed > 0 && !shared ? (
            <Link href={`${home}?tab=log&show=failed`} className="relative z-[1] inline-flex items-center text-destructive hover:underline">
              {t('failed', { count: day.failed })}
              <ChevronRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
          {bot.waiting.length > 0 ? (
            <Link href={`${home}?tab=chat`} className="relative z-[1] inline-flex items-center text-warning hover:underline">
              {t('waiting', { count: bot.waiting.length })}
              <ChevronRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
        </p>
      )}
    </article>
  );
}

function Next({ text, warn, children }: { text: string; warn?: boolean; children: React.ReactElement }) {
  return (
    <div className="flex flex-1 flex-col items-start justify-between gap-3">
      <p className={warn ? 'flex gap-2 text-warning' : 'text-muted-foreground'}>
        {warn ? <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : null}
        {text}
      </p>
      <Button asChild size="sm" variant={warn ? undefined : 'secondary'} className="relative z-[1]">
        {children}
      </Button>
    </div>
  );
}
