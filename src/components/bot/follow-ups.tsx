'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, Loader2, Send, Workflow, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { FollowUpView } from '@/lib/follow-ups/store';
import { cn } from '@/lib/shared/utils';

export type Plan = { action: 'send' | 'remind'; text: string; due_at: number; keeps: boolean };

const ICONS = { flow: Workflow, send: Send, remind: Bell };
const pad = (n: number) => String(n).padStart(2, '0');
/** 时间框要的写法，按浏览器的时区 */
const toLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** 几天后的早上 10 点 */
const morning = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(10, 0, 0, 0);
  return toLocal(d);
};
const SOON = [1, 3, 7] as const;

/** 和这个人约好的：流程里等着继续的，和主人自己约的 */
export function FollowUpList({ items, canEdit, onRemove }: { items: FollowUpView[]; canEdit: boolean; onRemove: (id: string) => Promise<unknown> }) {
  const t = useTranslations('Customer.followUp');
  const locale = useLocale();
  const [removing, setRemoving] = useState<string | null>(null);
  const when = (at: number) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return (
    <ul className="space-y-2">
      {items.map((x) => {
        const Icon = ICONS[x.action];
        return (
          <li key={x.id} className="flex items-start gap-2">
            <Icon className={cn('mt-1 size-3.5 shrink-0', x.fired ? 'text-warning' : 'text-muted-foreground')} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className={cn('text-xs', x.fired ? 'font-medium text-warning' : 'text-muted-foreground')}>
                {x.fired ? t('fired') : when(x.dueAt)} · {t(`does.${x.action}`)}
              </p>
              <p className="line-clamp-3 break-words text-[13px]">{x.text}</p>
            </div>
            {canEdit ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="-mr-2 -mt-1 shrink-0"
                aria-label={t('remove', { text: x.text })}
                disabled={removing === x.id}
                onClick={async () => {
                  setRemoving(x.id);
                  await onRemove(x.id);
                  setRemoving(null);
                }}
              >
                <X />
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** 约个时间：到时候发给他，或者提醒我。canSend：这个平台能主动发消息 */
export function FollowUpForm({ canSend, onSave, onClose }: { canSend: boolean; onSave: (plan: Plan) => Promise<boolean>; onClose: () => void }) {
  const t = useTranslations('Customer.followUp');
  const ui = useTranslations('Ui');
  const [action, setAction] = useState<Plan['action']>(canSend ? 'send' : 'remind');
  const [at, setAt] = useState(() => morning(1));
  const [text, setText] = useState('');
  const [keeps, setKeeps] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<'past' | 'text' | null>(null);
  return (
    <form
      // 这一段在资料的下半截，打开时可能只露出一点
      ref={(form) => {
        form?.scrollIntoView({ block: 'nearest' });
      }}
      className="space-y-3 rounded-lg border border-border p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const due = new Date(at).getTime();
        if (!(due > Date.now())) return setProblem('past');
        if (!text.trim()) return setProblem('text');
        setSaving(true);
        if (await onSave({ action, text: text.trim(), due_at: due, keeps })) onClose();
        else setSaving(false);
      }}
    >
      {canSend ? (
        <Segmented label={t('action')} value={action} onChange={setAction} options={(['send', 'remind'] as const).map((x) => ({ value: x, label: t(`does.${x}`) }))} />
      ) : (
        <p className="text-xs text-muted-foreground">{t('onlyRemind')}</p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="follow-at">{t('when')}</Label>
        <div className="flex flex-wrap gap-1.5">
          {SOON.map((days) => (
            <Button key={days} type="button" variant="outline" size="sm" className={cn(at === morning(days) && 'border-primary-line bg-primary-soft text-brand')} aria-pressed={at === morning(days)} onClick={() => setAt(morning(days))}>
              {t(`soon.${days}`)}
            </Button>
          ))}
        </div>
        <Input id="follow-at" type="datetime-local" required min={toLocal(new Date())} value={at} aria-invalid={problem === 'past'} onChange={(e) => { setAt(e.target.value); setProblem(null); }} />
        {problem === 'past' ? <p role="alert" className="text-xs text-destructive">{t('past')}</p> : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="follow-text">{t(`text.${action}`)}</Label>
        <Textarea id="follow-text" rows={3} maxLength={2000} value={text} placeholder={t(`example.${action}`)} aria-invalid={problem === 'text'} onChange={(e) => { setText(e.target.value); setProblem(null); }} />
        {problem === 'text' ? <p role="alert" className="text-xs text-destructive">{t('needText')}</p> : null}
      </div>
      {action === 'send' ? (
        <label className="flex min-h-9 items-center justify-between gap-3 text-[13px]">
          {t('stops')}
          <Switch checked={!keeps} onCheckedChange={(on) => setKeeps(!on)} />
        </label>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {ui('cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
