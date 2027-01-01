'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Globe, Pencil, Trash2, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { Missed, OptedOut, RunError } from '@/components/schedule/run-error';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Link, useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';
import { needsFields, type HookConfig } from '@/lib/notices/hook/config';
import type { LastResult, NoticeResult } from '@/lib/notices/results';
import type { NoticeState, PublicNotice } from '@/lib/notices/store';
import { cn } from '@/lib/shared/utils';

export type NoticeRow = PublicNotice & { botName: string; botOff: boolean; last?: NoticeResult; state?: NoticeState; /** 退订了的收件人 */ optedOut?: string[] };
const ICON = { feed: Globe, hook: Webhook } as const;
const BAD: LastResult['outcome'][] = ['error', 'partial', 'unsure', 'late'];

/** 网站有新内容、外部软件来消息时发的 */
export function NoticeList({ notices }: { notices: NoticeRow[] }) {
  const t = useTranslations('Notices.list');
  const s = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [removing, setRemoving] = useState<NoticeRow | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (url: string, method: 'PATCH' | 'POST' | 'DELETE', body: object, fallback: string, done?: string) => {
    setBusy(true);
    if (await sendJson(url, method, body, fallback)) {
      setRemoving(null);
      if (done) toast.success(done);
      router.refresh();
    }
    setBusy(false);
  };

  return (
    <Card className="overflow-hidden p-0">
      <h2 className="border-b border-border px-5 py-3 text-sm font-semibold">{t('title')}</h2>
      <ul className="divide-y divide-border">
        {notices.map((notice) => {
          const { id, last, state } = notice;
          const Icon = ICON[notice.kind];
          const to = notice.targets.map((x) => x.name || x.id);
          const bad = last && BAD.includes(last.outcome);
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-brand" aria-hidden>
                <Icon className="size-5" />
              </span>
              <div className="min-w-0 flex-1 basis-48 space-y-1">
                <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
                  <span className="break-words">{notice.name}</span>
                  <span className="text-xs font-normal text-muted-foreground">{t(notice.kind)}</span>
                </p>
                <p className="break-words text-xs text-muted-foreground">
                  {t('fromTo', { bot: notice.botName, to: to.length > 3 ? s('toMany', { names: to.slice(0, 3).join(s('comma')), count: to.length }) : to.join(s('comma')) })}
                  {notice.enabled || notice.stopped ? null : ` · ${t('off')}`}
                  {notice.kind === 'feed' && notice.enabled && state?.lastOkAt ? <> · {t.rich('checked', { datetime: () => <LocalTime value={state.lastOkAt!} /> })}</> : null}
                </p>
                {notice.stopped ? <p className="text-xs text-warning">{t('stopped')}</p> : notice.enabled && notice.botOff ? <p className="text-xs text-warning">{s('botOff')}</p> : null}
                {notice.enabled && state?.problem ? <p className="break-words text-xs font-medium text-destructive">{t('problem', { reason: state.problem })}</p> : null}
                {notice.kind === 'hook' && needsFields(notice.config as HookConfig) ? <p className="text-xs text-warning">{t('needsFields')}</p> : null}
                {state?.dropped ? <p className="text-xs text-warning">{t('dropped', { count: state.dropped })}</p> : null}
                <OptedOut names={notice.optedOut} />
                <p className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 break-words text-xs', bad ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                  {last ? (
                    <span>
                      {s.rich(`last.${last.outcome}`, { datetime: () => <LocalTime value={last.at} /> })}
                      {last.outcome !== 'ok' && last.error ? <RunError error={last.error} prefix={s('colon')} /> : null}
                      <Missed names={last.missed} />
                    </span>
                  ) : (
                    t('waiting')
                  )}
                  {last?.canResend && !notice.stopped ? (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(`/api/notices/${id}/retry`, 'POST', {}, s('resendFailed'), s('resending'))}>
                      {s(last.missed ? 'resendMissed' : 'resend')}
                    </Button>
                  ) : null}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button asChild variant="ghost" size="icon-sm">
                  <Link href={`/schedule/${id}`} aria-label={ui('edit')} title={ui('edit')}>
                    <Pencil />
                  </Link>
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={ui('delete')} title={ui('delete')} onClick={() => setRemoving(notice)}>
                  <Trash2 />
                </Button>
                <Switch checked={notice.enabled && !notice.stopped} disabled={busy || notice.stopped} aria-label={s('enable')} onCheckedChange={(enabled) => void run(`/api/notices/${id}`, 'PATCH', { enabled }, ui('saveFailed'))} />
              </div>
            </li>
          );
        })}
      </ul>
      <Overlay isOpen={removing !== null} onClose={() => setRemoving(null)} title={t('deleteTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{t('deleteText')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRemoving(null)}>
              {ui('cancel')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => removing && void run(`/api/notices/${removing.id}`, 'DELETE', {}, ui('deleteFailed'))}>
              {ui('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
