'use client';

import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import type { Template } from './templates';

/** 从能做的事里挑一个，打开就是连好的图 */
export function Library({ templates, blank, onOpen, onClose }: { templates: Template[]; blank: Template; onOpen: (template: Template) => void; onClose: () => void }) {
  const t = useTranslations('Canvas');
  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-background">
      <div className="mx-auto max-w-6xl space-y-7 px-5 py-8 sm:py-10">
        <header className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">{t('libraryTitle')}</h1>
            <p className="text-sm text-muted-foreground">{t('libraryHint')}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label={t('close')} onClick={onClose}>
            <X />
          </Button>
        </header>
        {(['answer', 'manage'] as const).map((group) => {
          const list = templates.filter((x) => x.group === group);
          return list.length === 0 ? null : (
            <section key={group} className="space-y-3">
              <h2 className="text-base font-semibold">{t(`libraryGroup.${group}`)}</h2>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-left shadow-surface-xs hover:border-primary focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => onOpen(template)}
                  >
                    <span className="text-base font-semibold">{template.name}</span>
                    <span className="flex w-full flex-1 flex-col gap-2 rounded-xl bg-muted p-3 text-sm">
                      <span className={cn(template.talk.said ? 'ml-auto max-w-[88%] rounded-xl border border-primary-line bg-primary-soft px-3 py-1.5' : 'mx-auto text-xs text-muted-foreground')}>
                        {template.talk.first}
                      </span>
                      <span className="mr-auto max-w-[88%] rounded-xl border border-border bg-card px-3 py-1.5">{template.talk.reply}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        <Button type="button" variant="outline" onClick={() => onOpen(blank)}>
          <Plus aria-hidden /> {t('blank')}
        </Button>
      </div>
    </div>
  );
}
