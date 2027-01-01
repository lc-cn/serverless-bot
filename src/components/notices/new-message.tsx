'use client';

import { useState, type ComponentProps } from 'react';
import { useTranslations } from 'next-intl';
import { Clock, Globe, Webhook } from 'lucide-react';
import { ScheduleForm } from '@/components/schedule/schedule-form';
import type { HookConfig } from '@/lib/notices/hook/config';
import { isNoticeReady, NOTICE_KINDS, type NoticeKind } from '@/lib/notices/settings';
import { cn } from '@/lib/shared/utils';
import { NoticeForm } from './notice-form';

type Start = 'time' | NoticeKind;
const ICON = { time: Clock, feed: Globe, hook: Webhook } as const;

/** 新建时先选什么时候发。只有定时一种时不显示选择，和以前一样 */
export function NewMessage({ start: first = 'time', suggestedName, suggestedConfig, ...form }: ComponentProps<typeof ScheduleForm> & { start?: Start; suggestedName?: string; suggestedConfig?: Partial<HookConfig> }) {
  const t = useTranslations('Notices.kind');
  const starts: Start[] = ['time', ...NOTICE_KINDS.filter(isNoticeReady)];
  const [start, setStart] = useState<Start>(starts.includes(first) ? first : 'time');
  if (starts.length === 1) return <ScheduleForm {...form} />;
  const picker = (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">{t('label')}</legend>
      <div className={cn('grid gap-3', starts.length > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
        {starts.map((x) => {
          const Icon = ICON[x];
          return (
            <label key={x} className={cn('relative flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring', x === start ? 'border-primary bg-primary-soft' : 'border-border hover:border-primary-line')}>
              <input type="radio" name="start" value={x} checked={x === start} onChange={() => setStart(x)} className="sr-only" />
              <Icon className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
              <span className="min-w-0 space-y-0.5">
                <span className="block text-sm font-medium">{t(x)}</span>
                <span className="block text-xs text-muted-foreground">{t(`${x}Hint`)}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
  return start === 'time' ? <ScheduleForm {...form}>{picker}</ScheduleForm> : <NoticeForm key={start} kind={start} bots={form.bots} botId={form.botId} suggestedName={start === first ? suggestedName : undefined} suggestedConfig={start === first ? suggestedConfig : undefined}>{picker}</NoticeForm>;
}
