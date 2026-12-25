'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Link, useRouter } from '@/i18n/navigation';
import type { ScheduledItem } from '@/lib/bots/scheduled-message';
import { sendJson } from '@/lib/http/send-json';
import { useWhenText } from './use-when-text';

export type ScheduleRow = ScheduledItem & { botName: string; jobName: string };

export function ScheduleList({ tasks }: { tasks: ScheduleRow[] }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const whenText = useWhenText();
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
            <li key={task.id} className="flex items-start gap-3 px-5 py-4 sm:px-6">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-semibold">{whenText(task.cronExpr)}</p>
                <p className="line-clamp-2 break-words">{message ? message.text : t('runsJob', { name: task.jobName })}</p>
                <p className="break-words text-sm text-muted-foreground">
                  {to ? t('fromTo', { bot: task.botName, to }) : task.botName}
                  {task.lastRunAt != null ? (
                    <>
                      {' · '}
                      {t.rich('lastRun', { datetime: () => <LocalTime value={task.lastRunAt!} /> })}
                    </>
                  ) : null}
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
