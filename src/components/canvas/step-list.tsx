'use client';

import { Fragment, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, CornerDownRight, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { eventsFor, mergeOf, nextOf, type Out } from '@/lib/canvas/graph';
import { cn } from '@/lib/shared/utils';
import { useEditor } from './editor-context';
import { lookOf, useDescribe } from './kinds';
import { AddStep, BranchLabel, cardClass, EmptyOut, StepIcon, StepSummary } from './step-card';
import { StepFields } from './step-fields';

function Line({ from, out }: { from: string; out: Out }) {
  return (
    <span className="flex shrink-0 flex-col items-center before:h-3 before:border-l-2 before:border-input after:h-3 after:border-l-2 after:border-input">
      <AddStep from={from} out={out} />
    </span>
  );
}

/** 手机上用的样子：同一张图从上到下排成一列 */
export function StepList({ side = false }: { /** 右边开着“试一试” */ side?: boolean }) {
  const t = useTranslations('Canvas');
  const describe = useDescribe();
  const { nodes, links, select, selected, run, connected } = useEditor();
  const byId = new Map(nodes.map((n) => [n.id, n.data]));
  const shown = new Set<string>();

  const walk = (id: string | undefined, stop?: string): ReactNode => {
    const data = id === undefined ? undefined : byId.get(id);
    if (!id || !data || id === stop) return null;
    // 两条路走到同一步、但不是每条路都经过它时，后一条写明接到哪里
    if (shown.has(id)) {
      return (
        <p className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
          <CornerDownRight className="size-4" aria-hidden /> {t('goTo', { name: describe(data).label })}
        </p>
      );
    }
    shown.add(id);
    const merge = data.kind === 'check' ? mergeOf(nodes, links, id) : undefined;
    return (
      <Fragment key={id}>
        <button type="button" className={cn('w-full max-w-105', cardClass({ selected: selected === id, run, id, start: data.kind === 'start' }))} onClick={() => select(id)}>
          <StepSummary id={id} data={data} />
        </button>
        {data.kind === 'check' ? (
          <>
            {(['yes', 'no'] as const).map((out) => {
              const next = nextOf(links, id, out);
              return (
                <div key={out} className="mt-3 flex w-full max-w-105 flex-col items-center rounded-xl bg-muted p-3">
                  <span className="self-start">
                    <BranchLabel out={out} />
                  </span>
                  <Line from={id} out={out} />
                  {next ? walk(next, merge ?? stop) : <EmptyOut from={id} out={out} />}
                </div>
              );
            })}
            {merge && merge !== stop ? (
              <>
                <span className="flex items-center gap-1 py-2.5 text-xs text-muted-foreground">
                  <ArrowDown className="size-4" aria-hidden /> {t('then')}
                </span>
                {walk(merge, stop)}
              </>
            ) : null}
          </>
        ) : (
          <>
            <Line from={id} out="out" />
            {walk(nextOf(links, id, 'out'), stop)}
          </>
        )}
      </Fragment>
    );
  };

  const loose = nodes.length - connected.size;
  return (
    <div className={cn('flex h-full flex-col items-center overflow-auto px-4 pt-5 pb-32', (selected || side) && 'sm:mr-88 sm:pb-8 lg:mr-120')}>
      {walk(nodes.find((n) => n.data.kind === 'start')?.id)}
      {loose > 0 ? <p className="py-4 text-sm text-warning">{t('looseCount', { count: loose })}</p> : null}
    </div>
  );
}

/** 手机上点一步，从底部弹出它的内容；平板上放在列表右边 */
export function StepSheet({ id }: { id: string }) {
  const t = useTranslations('Canvas');
  const describe = useDescribe();
  const { bot, nodes, select, edit, remove, neighbor, move } = useEditor();
  const data = nodes.find((n) => n.id === id)?.data;
  if (!data) return null;
  const { label } = describe(data);
  return (
    <section aria-label={label} className="absolute inset-x-0 bottom-0 z-30 max-h-[78%] space-y-4 overflow-auto rounded-t-2xl sm:inset-y-0 sm:left-auto sm:max-h-none sm:w-88 lg:w-120 sm:rounded-none sm:border-y-0 sm:border-r-0 border border-border bg-card p-4 shadow-surface-lg">
      <div className="flex items-center gap-3">
        <StepIcon {...lookOf(data)} />
        <h2 className="flex-1 text-base font-semibold">{data.kind === 'start' ? t('whenToStart') : label}</h2>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('close')} onClick={() => select(null)}>
          <X />
        </Button>
      </div>
      {data.kind === 'start' && eventsFor(bot.platform).length > 1 ? (
        <Segmented
          label={t('whenToStart')}
          value={data.event}
          onChange={(event) => edit(id, { event })}
          options={eventsFor(bot.platform).map((value) => ({ value, label: t(`eventShort.${value}`) }))}
        />
      ) : null}
      <StepFields key={`${id}-${data.kind}`} id={id} data={data} />
      {data.kind === 'start' ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {([[-1, ArrowUp, 'moveUp'], [1, ArrowDown, 'moveDown']] as const).map(([by, Icon, key]) =>
            neighbor(id, by) ? (
              <Button key={key} type="button" variant="outline" onClick={() => move(id, by)}>
                <Icon aria-hidden /> {t(key)}
              </Button>
            ) : null,
          )}
          <Button type="button" variant="danger-text" className="ml-auto" onClick={() => remove([id])}>
            <Trash2 aria-hidden /> {t('remove')}
          </Button>
        </div>
      )}
    </section>
  );
}
