'use client';

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronsUpDown, LayoutGrid, Plus, type LucideIcon } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/shared/utils';
import { PlatformMark } from './platform-mark';

export type NavSection<K extends string> = {
  key: K;
  icon: LucideIcon;
  /** features：它能做的事，归在一起 */
  group: 'top' | 'features' | 'bottom';
  /** 有几个人在等 */
  badge?: number;
  /** 还没用上的 */
  off?: boolean;
  /** 选了，还差一步 */
  todo?: boolean;
  /** 里面有没保存的修改 */
  unsaved?: boolean;
};
type NamedBot = { id: string; platform: string; name: string };
const GROUPS = ['top', 'features', 'bottom'] as const;

/** 一个机器人里面的所有页面，都在这里，没打开的功能也列着。宽的时候是左边一栏，窄的时候是上面一行 */
export function BotNav<K extends string>({
  bot,
  others,
  sections,
  active,
  query,
  onGo,
  status,
  detail,
  control,
  className,
}: {
  bot: NamedBot;
  others: NamedBot[];
  sections: NavSection<K>[];
  active: K;
  /** 网址里的查询部分 */
  query: (key: K) => string;
  onGo: (key: K) => void;
  status: ReactNode;
  detail: ReactNode;
  control: ReactNode;
  className?: string;
}) {
  const t = useTranslations('BotHomeClient');
  const row = useRef<HTMLElement>(null);
  // 窄屏上当前这一项可能在右边看不见的地方
  useEffect(() => {
    const box = row.current;
    const item = box?.querySelector<HTMLElement>('[aria-current]');
    if (box && item && box.scrollWidth > box.clientWidth) box.scrollTo({ left: item.offsetLeft - (box.clientWidth - item.offsetWidth) / 2, behavior: 'smooth' });
  }, [active]);
  /** 一行放不下时，哪一边还有 */
  const [more, setMore] = useState('');
  useEffect(() => {
    const box = row.current;
    if (!box) return;
    const look = () => setMore([box.scrollLeft > 4 && 'left', box.scrollLeft + box.clientWidth < box.scrollWidth - 4 && 'right'].filter(Boolean).join(' '));
    look();
    const size = new ResizeObserver(look);
    size.observe(box);
    box.addEventListener('scroll', look, { passive: true });
    return () => {
      size.disconnect();
      box.removeEventListener('scroll', look);
    };
  }, [sections.length]);
  const [switching, setSwitching] = useState(false);
  // 有没保存的修改时，点别的机器人会先被拦下来问一句，菜单收不到这次点击，要自己收起来
  useEffect(() => {
    if (!switching) return;
    const close = (e: globalThis.MouseEvent) => {
      if ((e.target as Element).closest?.('[role=menuitem]')) setTimeout(() => setSwitching(false));
    };
    window.addEventListener('click', close, true);
    return () => window.removeEventListener('click', close, true);
  }, [switching]);
  const click = (e: MouseEvent, key: K) => {
    // 在新标签页打开的照常
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onGo(key);
  };

  return (
    <div className={cn('bot-nav', className)}>
      <header className="bot-nav-head">
        <PlatformMark platform={bot.platform} className="size-12 side:size-10 side:rounded-xl" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            <h1 className="-ml-1.5 flex min-w-0 max-w-full">
            <DropdownMenu open={switching} onOpenChange={setSwitching}>
              <DropdownMenuTrigger asChild>
                <button type="button" title={t('switchBot')} className="flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-lg px-1.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                  <span className="console-page-title min-w-0 truncate side:text-base!">{bot.name}</span>
                  <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">{t('switchBot')}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-[70dvh] w-64 overflow-y-auto">
                <DropdownMenuItem disabled className="opacity-100!">
                  <PlatformMark platform={bot.platform} className="size-6 rounded-md" />
                  <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                  <Check aria-hidden />
                </DropdownMenuItem>
                {/* 换过去还在同一个页面 */}
                {others.map((x) => (
                  <DropdownMenuItem key={x.id} asChild>
                    <Link href={`/adapter/${x.platform}/${x.id}${query(active)}`}>
                      <PlatformMark platform={x.platform} className="size-6 rounded-md" />
                      <span className="min-w-0 flex-1 truncate">{x.name}</span>
                    </Link>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/dashboard">
                    <LayoutGrid aria-hidden />
                    {t('allBots')}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/adapter/new">
                    <Plus aria-hidden />
                    {t('addBot')}
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            </h1>
            <span className="side:hidden">{status}</span>
          </div>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground side:text-xs">{detail}</p>
        </div>
        <div className="side:hidden">{control}</div>
      </header>
      <div className="flex items-center justify-between gap-2 border-b border-border px-1 pb-3 max-side:hidden">
        {status}
        {control}
      </div>

      <nav ref={row} className="bot-nav-items" data-more={more || undefined} aria-label={t('navLabel', { name: bot.name })}>
        {GROUPS.map((group) => {
          const items = sections.filter((x) => x.group === group);
          return items.length > 0 ? (
            <div key={group} role="group" aria-label={group === 'features' ? t('features') : undefined} className="bot-nav-group">
              {group === 'features' ? <p className="bot-nav-label" aria-hidden>{t('features')}</p> : null}
              {items.map(({ key, icon: Icon, badge, off, todo, unsaved }) => (
                <a key={key} href={query(key) || '?'} aria-current={key === active ? 'page' : undefined} className={cn('console-nav-item', key === active && 'is-active')} onClick={(e) => click(e, key)}>
                  <span className="console-nav-icon">
                    <Icon aria-hidden />
                  </span>
                  <span className="bot-nav-name truncate">{t(`tab.${key as string}`)}</span>
                  {unsaved ? (
                    <span className="bot-nav-mark ml-auto shrink-0 rounded-full bg-warning-soft px-1.5 text-[11px] font-medium leading-5 text-warning">{t('unsaved')}</span>
                  ) : badge ? (
                    <span className="bot-nav-mark ml-auto rounded-full bg-warning-soft px-1.5 text-[11px] font-medium leading-5 tabular-nums text-warning" aria-label={t('waiting', { count: badge })}>
                      {badge}
                    </span>
                  ) : todo ? (
                    <span className="ml-auto shrink-0 text-xs font-normal text-warning max-side:hidden">{t('isTodo')}</span>
                  ) : off ? (
                    <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground max-side:hidden">{t('notOn')}</span>
                  ) : null}
                </a>
              ))}
            </div>
          ) : null;
        })}
      </nav>
    </div>
  );
}

/** 每个页面开头说明这是做什么的；窄屏上面已经有名称，只留说明 */
export function SectionHead({ title, hint, children }: { title: string; hint: string; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 short:mb-2">
      <div className="min-w-0 flex-1 basis-60">
        <h2 className="text-xl font-semibold max-side:sr-only">{title}</h2>
        <p className="text-sm text-muted-foreground short:hidden">{hint}</p>
      </div>
      {children}
    </div>
  );
}
