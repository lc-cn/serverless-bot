'use client';

import { useTranslations } from 'next-intl';
import { Label } from '@/components/ui/label';
import { eventsFor, HOOK_APPS, isRepo, type HookApp } from '@/lib/notices/hook/config';
import { isNoticeReady } from '@/lib/notices/settings';
import { cn } from '@/lib/shared/utils';
import { HookAddress } from './hook-address';
import { HookFieldsPicker } from './hook-fields';
import { HookSigning } from './hook-signing';
import type { SourceFormProps } from './source-form';
import { useHookEvents } from './use-hook-events';

/** 收 GitHub、表单和其他软件的消息：选是哪个、把地址贴过去、收到以后选要发哪几项 */
export function HookForm({ value, onChange, noticeId, saved, toGroup }: SourceFormProps<'hook'>) {
  const t = useTranslations('HookNotice');
  const { app } = value;
  const received = useHookEvents(noticeId, value);
  const repo = isRepo(app);

  return (
    <div className="space-y-6">
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t('from')}</legend>
        <div className="flex flex-wrap gap-2">
          {HOOK_APPS.map((x) => (
            <label key={x} className={cn('relative flex min-h-10 cursor-pointer items-center rounded-lg border px-3 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring', x === app ? 'border-primary bg-primary-soft font-medium' : 'border-border hover:border-primary-line')}>
              <input type="radio" name="hook-app" value={x} checked={x === app} onChange={() => onChange({ ...value, app: x as HookApp, fields: [] })} className="sr-only" />
              {t(`app.${x}`)}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t(`about.${app}`)}{app === 'github' && isNoticeReady('feed') ? ` ${t('useFeed')}` : null}</p>
      </fieldset>

      {repo ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t('events')}</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {eventsFor(app).map((x) => (
              <label key={x} className="flex min-h-10 cursor-pointer items-center gap-3 text-sm">
                <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={value.events.includes(x)} onChange={(e) => onChange({ ...value, events: e.target.checked ? [...value.events, x] : value.events.filter((y) => y !== x) })} />
                {t(app === 'gitee' && x === 'release' ? 'event.tag' : `event.${x}`)}
              </label>
            ))}
          </div>
          {eventsFor(app).some((x) => value.events.includes(x)) ? null : <p className="text-sm text-warning">{t('noEvents')}</p>}
        </fieldset>
      ) : null}

      {!repo && toGroup ? <p className="rounded-xl border border-border bg-warning-soft p-3 text-sm">{t('strangers')}</p> : null}

      {noticeId && saved?.app !== app ? (
        <p className="rounded-xl border border-border bg-warning-soft p-3 text-sm">{t('saveApp')}</p>
      ) : noticeId ? (
        <>
          <HookAddress noticeId={noticeId} config={value} received={received} />
          {repo ? <HookSigning noticeId={noticeId} app={app} onSaved={received.reload} /> : <HookFieldsPicker config={value} events={received.events ?? []} onChange={(fields) => onChange({ ...value, fields })} />}
        </>
      ) : (
        <div className="space-y-1 rounded-xl border border-dashed border-border p-3">
          <Label asChild>
            <p>{t('address')}</p>
          </Label>
          <p className="text-sm text-muted-foreground">{t('saveFirst')}</p>
        </div>
      )}
    </div>
  );
}
