'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown } from 'lucide-react';
import { COMMON_EVENTS, EVENTS, eventsFor, type CanvasEvent } from '@/lib/canvas/graph';
import { cn } from '@/lib/shared/utils';
import { EVENT_ICONS } from './kinds';

const COMMON: readonly CanvasEvent[] = EVENTS.slice(0, COMMON_EVENTS);
/** 做不到的事比较多，要说明原因的平台 */
const LIMITED = ['wechat_mp', 'discord', 'web'] as const;

/** 什么时候开始：常用的直接列出来，其他的收在“更多”里 */
export function EventPicker({ platform, value, wide = false, onPick }: { platform: string; value?: CanvasEvent; /** 地方宽，全部列出来 */ wide?: boolean; onPick: (event: CanvasEvent) => void }) {
  const t = useTranslations('Canvas');
  const events = eventsFor(platform);
  const rest = events.filter((event) => !COMMON.includes(event));
  const [open, setOpen] = useState(wide || (value !== undefined && rest.includes(value)));
  const limited = LIMITED.find((x) => x === platform);
  return (
    <div className="space-y-2">
      <div role="group" aria-label={t('whenToStart')} className={cn('grid gap-2', wide ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5' : 'grid-cols-2')}>
        {events.filter((event) => open || COMMON.includes(event)).map((event) => {
          const Icon = EVENT_ICONS[event];
          return (
            <button
              key={event}
              type="button"
              aria-pressed={value === undefined ? undefined : value === event}
              className="flex min-h-10 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-left text-[13px] leading-tight font-medium hover:border-primary-line hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-brand"
              onClick={() => event !== value && onPick(event)}
            >
              <Icon className="size-4 shrink-0 text-brand" aria-hidden /> {t(`event.${event}`)}
            </button>
          );
        })}
      </div>
      {!open && rest.length > 0 ? (
        <button type="button" className="inline-flex min-h-8 items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" onClick={() => setOpen(true)}>
          <ChevronDown className="size-4" aria-hidden /> {t('moreEvents', { count: rest.length })}
        </button>
      ) : null}
      {limited ? <p className="text-xs text-muted-foreground">{t(`limited.${limited}`)}</p> : null}
    </div>
  );
}
