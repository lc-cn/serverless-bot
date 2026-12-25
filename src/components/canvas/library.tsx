'use client';

import { useTranslations } from 'next-intl';
import { Overlay } from '@/components/ui/overlay';
import { cn } from '@/lib/shared/utils';
import { lookOf, newStart, TONE_CLASS } from './kinds';
import { EventPicker } from './event-picker';
import type { Template } from './templates';
import { startOf } from '@/lib/canvas/graph';

/** 一件能做的事，用一来一回说明效果；和真的聊天一样，对方在左边 */
export function TemplateCard({ template, onOpen, compact = false }: { template: Template; onOpen: (template: Template) => void; compact?: boolean }) {
  const t = useTranslations('Canvas');
  const { graph, talk, name } = template;
  const { icon: Icon } = lookOf(startOf(graph).data);
  const needsAi = graph.nodes.some((n) => n.data.kind === 'ai');
  return (
    <button
      type="button"
      className="flex h-full w-full flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => onOpen(template)}
    >
      <span className="flex items-start gap-2 text-sm font-semibold">
        <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', TONE_CLASS.brand)}>
          <Icon className="size-3.5" aria-hidden />
        </span>
        <span className="min-w-0 pt-0.5">{name}</span>
      </span>
      <span className="flex w-full flex-1 flex-col gap-1.5 rounded-lg bg-muted p-2.5 text-[13px]">
        <span className={cn(talk.said ? 'mr-auto max-w-[90%] rounded-lg border border-border bg-card px-2.5 py-1' : 'mx-auto text-xs text-muted-foreground')}>
          {talk.first}
        </span>
        <span className="ml-auto max-w-[90%] rounded-lg border border-primary-line bg-primary-soft px-2.5 py-1">{talk.reply}</span>
      </span>
      {needsAi && !compact ? <span className="text-xs text-muted-foreground">{t('needsAi')}</span> : null}
    </button>
  );
}

/** 从能做的事里挑一个，打开就是连好的图 */
export function Library({ templates, blank, platform, onOpen, onClose }: { templates: Template[]; blank: Template; platform: string; onOpen: (template: Template) => void; onClose: () => void }) {
  const t = useTranslations('Canvas');
  return (
    <Overlay isOpen onClose={onClose} title={t('libraryTitle')} className="sm:max-w-4xl 2xl:max-w-6xl">
      <div className="space-y-5">
        {(['answer', 'manage'] as const).map((group) => {
          const list = templates.filter((x) => x.group === group);
          return list.length === 0 ? null : (
            <section key={group} className="space-y-2">
              <h3 className="text-sm font-semibold">{t(`libraryGroup.${group}`)}</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((template) => (
                  <TemplateCard key={template.id} template={template} onOpen={onOpen} />
                ))}
              </div>
            </section>
          );
        })}
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t('blank')}</h3>
          <EventPicker wide platform={platform} onPick={(event) => onOpen({ ...blank, graph: { ...blank.graph, nodes: blank.graph.nodes.map((n) => ({ ...n, data: newStart(event) })) } })} />
        </section>
      </div>
    </Overlay>
  );
}
