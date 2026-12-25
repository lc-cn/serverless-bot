'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Link, useRouter } from '@/i18n/navigation';
import { canPush } from '@/lib/bots/platform-abilities';
import type { ScheduledItem } from '@/lib/bots/scheduled-message';
import { sendJson } from '@/lib/http/send-json';
import { fromCron, REPEATS, toCron, type Repeat, type ScheduleTime } from '@/lib/shared/schedule-time';
import { RecipientPicker, type Recipient } from './recipient-picker';

export type ScheduleBot = { id: string; name: string; platform: string };
const CUSTOM = 'custom';
const MORNING: ScheduleTime = { repeat: 'daily', time: '09:00', weekday: 1, day: 1 };

/** 新建和编辑定时消息共用；以前绑定流水线的定时任务也能在这里改时间 */
export function ScheduleForm({ bots, task, jobName }: { bots: ScheduleBot[]; task?: ScheduledItem; jobName?: string }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [botId, setBotId] = useState(task?.botId ?? bots[0]?.id ?? '');
  const [to, setTo] = useState<Recipient>(task?.message ?? { type: 'private', id: '', name: '' });
  const [text, setText] = useState(task?.message?.text ?? '');
  const parsed = task ? fromCron(task.cronExpr) : MORNING;
  const [at, setAt] = useState(parsed ?? MORNING);
  const [custom, setCustom] = useState(parsed === null);
  const [cron, setCron] = useState(task?.cronExpr ?? toCron(MORNING));
  const [timezone, setTimezone] = useState(task?.timezone ?? '');
  /** 执行自己写的流水线，没有收件人和内容 */
  const isJob = Boolean(task && !task.message);
  const bot = bots.find((b) => b.id === botId);

  useEffect(() => {
    // 新建时用浏览器所在的时区
    setTimezone((zone) => zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isJob && !to.id.trim()) {
      toast.error(t('needRecipient'));
      return;
    }
    setSaving(true);
    const body = {
      botId,
      timezone,
      cronExpr: custom ? cron : toCron(at),
      ...(isJob ? {} : { message: { ...to, text } }),
    };
    const saved = await sendJson(task ? `/api/scheduled-tasks/${task.id}` : '/api/scheduled-tasks', task ? 'PATCH' : 'POST', body, ui('saveFailed'));
    if (saved) {
      router.push('/schedule');
      router.refresh();
    } else {
      setSaving(false);
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      <form onSubmit={submit} className="space-y-6">
        {isJob ? <p className="text-sm text-muted-foreground">{t('jobNote', { name: jobName ?? '' })}</p> : null}
        <div className="space-y-2">
          <Label htmlFor="task-bot">{t('bot')}</Label>
          <Select
            value={botId}
            onValueChange={(id) => {
              setBotId(id);
              setTo({ type: 'private', id: '', name: '' });
            }}
          >
            <SelectTrigger id="task-bot">
              <SelectValue placeholder={ui('pleaseSelect')} />
            </SelectTrigger>
            <SelectContent>
              {bots.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {bot && !canPush(bot.platform) ? (
            <p className="text-sm text-warning">{t(bot.platform === 'qq' ? 'limit.qq' : bot.platform === 'wechat_mp' ? 'limit.wechat_mp' : 'limit.other')}</p>
          ) : null}
        </div>

        {isJob ? null : (
          <>
            {bot ? <RecipientPicker bot={bot} value={to} onChange={setTo} /> : null}
            <div className="space-y-2">
              <Label htmlFor="task-text">{t('text')}</Label>
              <Textarea
                id="task-text"
                required
                rows={4}
                maxLength={4000}
                value={text}
                placeholder={t('textPlaceholder')}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
          </>
        )}

        <fieldset className="space-y-2">
          <Label htmlFor="task-repeat">{t('when')}</Label>
          <div className="flex flex-wrap gap-2">
            <Select
              value={custom ? CUSTOM : at.repeat}
              onValueChange={(key) => {
                setCustom(key === CUSTOM);
                if (key === CUSTOM) setCron(toCron(at));
                else setAt({ ...at, repeat: key as Repeat });
              }}
            >
              <SelectTrigger id="task-repeat" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REPEATS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {t(`preset.${key}`)}
                  </SelectItem>
                ))}
                <SelectItem value={CUSTOM}>{t('preset.custom')}</SelectItem>
              </SelectContent>
            </Select>
            {custom ? (
              <Input className="w-48 font-mono" required aria-label={t('cron')} value={cron} onChange={(e) => setCron(e.target.value)} />
            ) : (
              <>
                {at.repeat === 'weekly' ? (
                  <Select value={String(at.weekday)} onValueChange={(day) => setAt({ ...at, weekday: Number(day) })}>
                    <SelectTrigger className="w-28" aria-label={t('weekdayLabel')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {([1, 2, 3, 4, 5, 6, 0] as const).map((day) => (
                        <SelectItem key={day} value={String(day)}>
                          {t(`weekday.${day}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {at.repeat === 'monthly' ? (
                  <Select value={String(at.day)} onValueChange={(day) => setAt({ ...at, day: Number(day) })}>
                    <SelectTrigger className="w-28" aria-label={t('dayLabel')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((day) => (
                        <SelectItem key={day} value={day}>
                          {t('dayN', { day })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                <Input
                  type="time"
                  required
                  className="w-32"
                  aria-label={t('time')}
                  value={at.time}
                  onChange={(e) => e.target.value && setAt({ ...at, time: e.target.value })}
                />
              </>
            )}
          </div>
          {custom ? <p className="text-xs text-muted-foreground">{t('cronHint')}</p> : null}
          {!custom && at.repeat === 'hourly' ? <p className="text-xs text-muted-foreground">{t('hourlyHint')}</p> : null}
          {!custom && at.repeat === 'monthly' && at.day > 28 ? <p className="text-xs text-muted-foreground">{t('shortMonthHint')}</p> : null}
        </fieldset>

        <details>
          <summary className="w-fit cursor-pointer text-sm text-muted-foreground">{t('zone', { zone: timezone })}</summary>
          <Input className="mt-3 max-w-xs" required aria-label={t('timezone')} value={timezone} placeholder="Asia/Shanghai" onChange={(e) => setTimezone(e.target.value)} />
        </details>

        <div className="flex justify-end gap-2">
          <Button asChild variant="outline">
            <Link href="/schedule">{ui('cancel')}</Link>
          </Button>
          <Button type="submit" disabled={saving || !botId}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {ui('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
