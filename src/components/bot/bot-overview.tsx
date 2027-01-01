'use client';

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { BotStats } from './bot-stats';
import { RunLog, type RunLogShow } from './run-log';
import { SectionHead } from './bot-nav';

export type Ability<K extends string> = { key: K; icon: LucideIcon; on: boolean; /** 设好了，但机器人整个停着 */ paused?: boolean; /** 打开了，还有一步没做完 */ todo?: boolean; text: string };

/** 机器人的首页：它在做什么，答得怎么样，最近的消息有没有回上 */
export function BotOverview<K extends string>({
  bot,
  abilities,
  query,
  onGo,
  waiting,
  active,
  show,
  quiet,
  onOpenChat,
  children,
}: {
  bot: { id: string; platform: string };
  abilities: Ability<K>[];
  query: (key: K) => string;
  onGo: (key: K) => void;
  waiting: readonly string[];
  /** 正看着这一页 */
  active: boolean;
  /** 从“几次出错”点进来的，直接看出错的那些 */
  show: RunLogShow | null;
  /** 还没有人来过 */
  quiet: boolean;
  onOpenChat: (key: string) => void;
  /** 要先处理的事 */
  children?: ReactNode;
}) {
  const t = useTranslations('BotOverview');
  const n = useTranslations('BotHomeClient');
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (show) log.current?.scrollIntoView({ block: 'start' });
    // 从添加机器人那一页过来时，还停在往下滚过的位置
    else document.getElementById('main')?.scrollTo({ top: 0 });
  }, [show]);
  const click = (e: MouseEvent, key: K) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onGo(key);
  };
  const working = abilities.some((x) => x.on || x.paused);
  const chosen = !working && abilities.some((x) => x.todo);
  return (
    <div className="space-y-6">
      <div className="space-y-4 empty:hidden">{children}</div>
      <section>
        <SectionHead title={t(working ? 'title' : 'titleNew')} hint={t(working ? 'hint' : chosen ? 'hintChosen' : 'hintNew')} />
        <ul className={cn('grid gap-3', abilities.length === 4 ? 'sm:grid-cols-2 min-[90rem]:grid-cols-4' : 'grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))]')}>
          {abilities.map(({ key, icon: Icon, on, paused, todo, text }) => (
            <li key={key}>
              <a href={query(key)} onClick={(e) => click(e, key)} className="bot-card flex h-full items-start gap-3 rounded-2xl p-4 text-sm focus-visible:outline-2 focus-visible:outline-ring">
                <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', on ? 'bg-primary-soft text-brand' : 'bg-muted text-muted-foreground')} aria-hidden>
                  <Icon className="size-5" />
                </span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="flex items-center gap-2">
                    <span className="text-base font-semibold">{n(`tab.${key as string}`)}</span>
                    <span className={cn('flex items-center gap-1 text-xs', on ? 'text-success' : paused || todo ? 'text-warning' : 'text-muted-foreground')}>
                      {on ? <span className="size-1.5 rounded-full bg-current" aria-hidden /> : null}
                      {n(on ? 'isOn' : paused ? 'isPaused' : todo ? 'isTodo' : 'notOn')}
                    </span>
                  </span>
                  <span className="line-clamp-3 break-words text-muted-foreground">{text}</span>
                </span>
                <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      </section>
      <div ref={log} className={cn('grid scroll-mt-4 items-start gap-4', !quiet && '3xl:grid-cols-[minmax(0,1fr)_38rem]')}>
        {quiet ? null : (
          <div className="min-w-0 3xl:order-last 3xl:sticky 3xl:top-4">
            <BotStats botId={bot.id} waiting={waiting.length} />
          </div>
        )}
        <RunLog key={show ?? 'all'} query={new URLSearchParams({ platform: bot.platform, bot_id: bot.id }).toString()} initialShow={show ?? 'all'} waiting={waiting} active={active} onOpenChat={(peer) => onOpenChat(`${peer.type}:${peer.id}`)} />
      </div>
    </div>
  );
}
