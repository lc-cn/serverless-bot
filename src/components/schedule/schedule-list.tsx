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
import { sendJson } from '@/lib/http/send-json';
import { useZoneName } from './time-zone';
import { localTimeZone } from '@/lib/shared/time-zone';
import { useWhenText } from './use-when-text';

export type ScheduleRow = ScheduledItem & { botName: string; jobName: string; platform: string; nextRunAt: number | null };

export function ScheduleList({ tasks }: { tasks: ScheduleRow[] }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const whenText = useWhenText();
  const zoneName = useZoneName();
  const [myZone, setMyZone] = useState('Asia/Shanghai');
  useEffect(() => setMyZone(localTimeZone()), []);
  const [removing, setRemoving] = useState<ScheduleRow | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (id: string, method: 'PATCH' | 'DELETE', body?: object) => {
    setBusy(true);
    const ok = await sendJson(`/api/scheduled-tasks/${id}`, method, body, ui(method === 'DELETE' ? 'deleteFailed' : 'saveFailed'));
    if (ok) {
      setRemoving(null);
      router.refresh();
    }
    setBusy(false);
  };

  return (
    <Card className="overflow-hidden p-0">
      <ul className="divide-y divide-border">
        {tasks.map((task) => {
          const { message } = task;
          const to = message && (message.name || message.id);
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
                <p className="line-clamp-2 break-words text-sm">{message ? message.text : t('runsJob', { name: task.jobName })}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {to ? t('fromTo', { bot: task.botName, to }) : task.botName}
                  {' · '}
                  {task.enabled && task.nextRunAt !== null
                    ? t.rich('nextRun', { datetime: () => <LocalTime value={task.nextRunAt!} /> })
                    : t('off')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button asChild variant="ghost" size="icon-sm">
                  <Link href={`/schedule/${task.id}`} aria-label={ui('edit')} title={ui('edit')}>
                    <Pencil />
                  </Link>
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={ui('delete')} title={ui('delete')} onClick={() => setRemoving(task)}>
                  <Trash2 />
                </Button>
                <Switch checked={task.enabled} disabled={busy} aria-label={t('enable')} onCheckedChange={(enabled) => void run(task.id, 'PATCH', { enabled })} />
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
            <Button type="button" variant="destructive" disabled={busy} onClick={() => removing && void run(removing.id, 'DELETE')}>
              {ui('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </Card>
  );
}
