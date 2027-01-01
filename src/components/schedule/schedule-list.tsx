'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CalendarClock, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Link, useRouter } from '@/i18n/navigation';
import type { ScheduledItem } from '@/lib/bots/scheduled-message';
import type { LastResult } from '@/lib/notices/results';
import { sendJson } from '@/lib/http/send-json';
import { readOnce } from '@/lib/shared/schedule-time';
import { useZoneName } from './time-zone';
import { localTimeZone } from '@/lib/shared/time-zone';
import { toast } from 'sonner';
import { cn } from '@/lib/shared/utils';
import type { ScheduledTaskRun } from '@/types';
import { useExtrasText } from '@/components/bot/reply-extras-fields';
import { Missed, OptedOut, RunError } from './run-error';
import { useWhenText } from './use-when-text';

export type ScheduleRow = Pick<ScheduledItem, 'id' | 'cronExpr' | 'timezone' | 'enabled' | 'botId' | 'message'> & {
  botName: string;
  jobName: string;
  platform: string;
  nextRunAt: number | null;
  lastRunAt: number | null;
  /** 最近一次的结果 */
  last?: LastResult;
  /** 退订了的收件人 */
  optedOut?: string[];
  canResend?: boolean;
  /** 机器人停着，到点不会发 */
  botOff?: boolean;
  /** 在画布里搭的，到画布里改 */
  canvas?: boolean;
};
const BAD: ScheduledTaskRun['outcome'][] = ['error', 'partial', 'unsure', 'late'];
const urlOf = (row: ScheduleRow) => (row.canvas ? `/api/bots/${encodeURIComponent(row.botId)}/canvases/${row.id}` : `/api/scheduled-tasks/${row.id}`);

export function ScheduleList({ tasks }: { tasks: ScheduleRow[] }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const whenText = useWhenText();
  const zoneName = useZoneName();
  const extrasText = useExtrasText();
  const c = useTranslations('Canvas');
  const said = ({ text, extras }: NonNullable<ScheduleRow['message']>) => {
    const more = extrasText(extras);
    return more ? c('withExtras', { text, extras: more }) : text;
  };
  const [myZone, setMyZone] = useState('Asia/Shanghai');
  useEffect(() => setMyZone(localTimeZone()), []);
  const [removing, setRemoving] = useState<ScheduleRow | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (row: ScheduleRow, method: 'PATCH' | 'DELETE', body?: object) => {
    setBusy(true);
    const ok = await sendJson(urlOf(row), method, body, ui(method === 'DELETE' ? 'deleteFailed' : 'saveFailed'));
    if (ok) {
      setRemoving(null);
      router.refresh();
    }
    setBusy(false);
  };

  const resend = async (row: ScheduleRow) => {
    setBusy(true);
    if (await sendJson(`/api/scheduled-tasks/${row.id}/retry`, 'POST', {}, t('resendFailed'))) {
      toast.success(t('resending'));
      router.refresh();
    }
    setBusy(false);
  };

  return (
    <Card className="overflow-hidden p-0">
      <ul className="divide-y divide-border">
        {tasks.map((task) => {
          const { message } = task;
          const to = message?.targets.map((x) => x.name || x.id);
          const bad = task.last && BAD.includes(task.last.outcome);
          return (
            <li key={task.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-brand" aria-hidden>
                <CalendarClock className="size-5" />
              </span>
              <div className="min-w-0 flex-1 basis-48 space-y-1">
                <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
                  {whenText(task.cronExpr)}
                  {task.timezone === myZone ? null : <span className="text-xs font-normal text-muted-foreground">{zoneName(task.timezone)}</span>}
                </p>
                <p className="line-clamp-2 break-words text-sm">{message ? said(message) : t('runsJob', { name: task.jobName })}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {to?.length ? t('fromTo', { bot: task.botName, to: to.length > 3 ? t('toMany', { names: to.slice(0, 3).join(t('comma')), count: to.length }) : to.join(t('comma')) }) : task.botName}
                  {' · '}
                  {task.enabled && task.nextRunAt !== null
                    ? t.rich('nextRun', { datetime: () => <LocalTime value={task.nextRunAt!} zone={task.timezone} /> })
                    : !task.enabled || !readOnce(task.cronExpr) ? t('off') : task.lastRunAt ? t.rich('onceRan', { datetime: () => <LocalTime value={task.lastRunAt!} zone={task.timezone} /> }) : t('onceDone')}
                </p>
                {task.enabled && task.botOff ? <p className="text-xs text-warning">{t('botOff')}</p> : null}
                <OptedOut names={task.optedOut} />
                {task.last ? (
                  <p className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 break-words text-xs', bad ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                    <span>
                      {t.rich(`last.${task.last.outcome}`, { datetime: () => <LocalTime value={task.last!.at} zone={task.timezone} /> })}
                      {bad && task.last.error ? <RunError error={task.last.error} prefix={t('colon')} /> : null}
                      <Missed names={task.last.missed} />
                    </span>
                    {task.canResend ? (
                      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void resend(task)}>
                        {t(task.last.missed ? 'resendMissed' : 'resend')}
                      </Button>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button asChild variant="ghost" size="icon-sm">
                  <Link href={task.canvas ? `/adapter/${task.platform}/${task.botId}/flow/${task.id}` : `/schedule/${task.id}`} aria-label={ui('edit')} title={ui('edit')}>
                    <Pencil />
                  </Link>
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={ui('delete')} title={ui('delete')} onClick={() => setRemoving(task)}>
                  <Trash2 />
                </Button>
                <Switch checked={task.enabled} disabled={busy} aria-label={t('enable')} onCheckedChange={(enabled) => void run(task, 'PATCH', { enabled })} />
              </div>
            </li>
          );
        })}
      </ul>
      <Overlay isOpen={removing !== null} onClose={() => setRemoving(null)} title={t('deleteTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{ui('confirmDeleteSchedule')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRemoving(null)}>
              {ui('cancel')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => removing && void run(removing, 'DELETE')}>
              {ui('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
