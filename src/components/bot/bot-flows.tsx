'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useDescribe } from '@/components/canvas/kinds';
import { useTemplates } from '@/components/canvas/templates';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Link, useRouter } from '@/i18n/navigation';
import { findProblems, startOf, type Graph } from '@/lib/canvas/graph';
import { sendJson } from '@/lib/http/send-json';

export type BotFlow = { id: string; name: string; enabled: boolean; graph: Graph };

/** 自己搭的流程：列出已有的；一个都没有时直接列出能做什么 */
export function BotFlows({ bot, flows, canUseAi, canEdit }: { bot: { id: string; platform: string }; flows: BotFlow[]; canUseAi: boolean; canEdit: boolean }) {
  const t = useTranslations('BotFlows');
  const describe = useDescribe();
  const router = useRouter();
  const { templates } = useTemplates(bot.platform, { modelId: '', canUseAi });
  const [deleting, setDeleting] = useState<BotFlow | null>(null);
  const [busy, setBusy] = useState(false);
  const page = (id: string) => `/adapter/${bot.platform}/${bot.id}/flow/${id}`;
  const url = (id: string) => `/api/bots/${encodeURIComponent(bot.id)}/canvases/${id}`;

  if (!canEdit && flows.length === 0) return null;

  const run = async (request: Promise<unknown>) => {
    setBusy(true);
    if (await request) {
      setDeleting(null);
      router.refresh();
    }
    setBusy(false);
  };

  return (
    <Card className="space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
        </div>
        {canEdit ? (
          <Button asChild variant="outline" size="sm">
            <Link href={page('new')}>
              <Plus aria-hidden />
              {t(flows.length > 0 ? 'add' : 'library')}
            </Link>
          </Button>
        ) : null}
      </div>
      {flows.length > 0 ? (
        <ul className="divide-y divide-border">
          {flows.map((flow) => {
            const unfinished = findProblems(flow.graph, bot.platform).length > 0;
            const { label, text } = describe(startOf(flow.graph).data);
            return (
              <li key={flow.id} className="flex items-start gap-3 py-3 text-sm first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="font-medium break-words">{flow.name}</p>
                  <p className="line-clamp-2 break-words text-muted-foreground">{t('starts', { when: label, detail: text })}</p>
                  {unfinished ? <p className="text-warning">{t('unfinished')}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canEdit ? (
                    <>
                      <Button asChild variant="ghost" size="icon-sm">
                        <Link href={page(flow.id)} aria-label={t('editNamed', { name: flow.name })} title={t('edit')}>
                          <Pencil />
                        </Link>
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={t('deleteNamed', { name: flow.name })} title={t('delete')} onClick={() => setDeleting(flow)}>
                        <Trash2 />
                      </Button>
                    </>
                  ) : null}
                  <Switch
                    checked={flow.enabled}
                    disabled={busy || !canEdit || (unfinished && !flow.enabled)}
                    aria-label={t('toggle', { name: flow.name })}
                    onCheckedChange={(enabled) => void run(sendJson(url(flow.id), 'PATCH', { enabled }, t('saveFailed')))}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {templates.slice(0, 6).map(({ id, name }) => (
            <li key={id}>
              <Link
                href={`${page('new')}?use=${id}`}
                className="flex h-full min-h-11 items-center rounded-xl bg-muted px-3.5 py-2.5 text-sm font-medium hover:bg-primary-soft hover:text-brand focus-visible:outline-2 focus-visible:outline-ring"
              >
                {name}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Overlay isOpen={deleting !== null} onClose={() => setDeleting(null)} title={t('deleteTitle')}>
        <div className="space-y-5">
          <p className="text-sm break-words">{t('deleteConfirm', { name: deleting?.name ?? '' })}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDeleting(null)}>
              {t('cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => deleting && void run(sendJson(url(deleting.id), 'DELETE', undefined, t('saveFailed')))}
            >
              {t('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
