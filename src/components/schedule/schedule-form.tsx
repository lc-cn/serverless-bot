'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/http/send-json';
import type { ScheduledTask } from '@/types';

const PRESETS = {
  hourly: '0 * * * *',
  daily: '0 9 * * *',
  weekdays: '0 9 * * 1-5',
  weekly: '0 9 * * 1',
  monthly: '0 9 1 * *',
} as const;
const PRESET_KEYS = Object.keys(PRESETS) as (keyof typeof PRESETS)[];
const CUSTOM = 'custom';

type Option = { id: string; name: string };

/** 新建和编辑定时任务共用 */
export function ScheduleForm({ task }: { task?: ScheduledTask }) {
  const t = useTranslations('Dashboard.schedule');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [jobs, setJobs] = useState<Option[]>([]);
  const [bots, setBots] = useState<Option[]>([]);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: task?.name ?? '',
    description: task?.description ?? '',
    enabled: task?.enabled ?? true,
    cronExpr: task?.cronExpr ?? PRESETS.daily,
    timezone: task?.timezone ?? '',
    jobId: task?.jobId ?? '',
    botId: task?.botId ?? '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    // 新任务默认用浏览器所在的时区
    setForm((f) => ({ ...f, timezone: f.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }));
    void (async () => {
      const res = await fetch('/api/scheduled-tasks').catch(() => null);
      const data = res?.ok ? await res.json() : {};
      setJobs(data.jobs ?? []);
      setBots(data.bots ?? []);
    })();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const url = task ? `/api/scheduled-tasks/${task.id}` : '/api/scheduled-tasks';
    const saved = await sendJson(url, task ? 'PATCH' : 'POST', form, ui('saveFailed'));
    if (saved) router.push('/schedule');
    else setSaving(false);
  };

  const preset = PRESET_KEYS.find((key) => PRESETS[key] === form.cronExpr.trim()) ?? CUSTOM;

  return (
    <Card>
      <CardContent className="pt-6">
        <form onSubmit={submit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="task-name">{t('name')}</Label>
            <Input id="task-name" required value={form.name} placeholder={t('namePlaceholder')} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-description">{t('note')}</Label>
            <Input id="task-description" value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>{t('when')}</Label>
              <Select
                value={preset}
                onValueChange={(key) => key !== CUSTOM && set({ cronExpr: PRESETS[key as keyof typeof PRESETS] })}
              >
                <SelectTrigger aria-label={t('when')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRESET_KEYS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {t(`preset.${key}`)}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM}>{t('preset.custom')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="task-timezone">{t('timezone')}</Label>
              <Input id="task-timezone" required value={form.timezone} placeholder="Asia/Shanghai" onChange={(e) => set({ timezone: e.target.value })} />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-cron">{t('cron')}</Label>
            <Input id="task-cron" required className="font-mono" value={form.cronExpr} onChange={(e) => set({ cronExpr: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t('cronHint')}</p>
          </div>

          {(
            [
              ['jobId', jobs, 'job', '/job'],
              ['botId', bots, 'bot', '/adapter'],
            ] as const
          ).map(([field, options, key, href]) => (
            <div key={field} className="space-y-2">
              <Label>{t(key)}</Label>
              <Select value={form[field]} onValueChange={(id) => id && set({ [field]: id })}>
                <SelectTrigger aria-label={t(key)}>
                  <SelectValue placeholder={ui('pleaseSelect')} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t.rich(`${key}Hint`, {
                  link: (chunks) => (
                    <Link href={href} className="text-primary underline underline-offset-4">
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
            </div>
          ))}

          <div className="flex items-center gap-3">
            <Switch id="task-enabled" checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} />
            <Label htmlFor="task-enabled">{t('enable')}</Label>
          </div>

          <div className="flex gap-2">
            <Button type="submit" disabled={saving || !form.jobId || !form.botId}>
              {saving ? ui('saving') : ui('save')}
            </Button>
            <Button asChild variant="outline">
              <Link href="/schedule">{ui('cancel')}</Link>
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
