'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert, CircleCheck, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import type { HookApp, HookConfig } from '@/lib/notices/hook/config';
import type { Received } from './use-hook-events';

const STEPS = { github: 4, gitee: 3, jinshuju: 4, feishu: 4, other: 3 } as const satisfies Record<HookApp, number>;
/** 对方页面上的格子，照原来的英文名写 */
const GITHUB_BOX = { release: 'Releases', issue: 'Issues', pull: 'Pull requests', build: 'Workflow runs', push: 'Pushes' } as const;
const GITEE_BOX = { release: 'Tag Push', issue: 'Issue', pull: 'Pull Request', push: 'Push', build: '' } as const;

/** 接收地址、贴到哪里、接通了没有 */
export function HookAddress({ noticeId, config, received }: { noticeId: string; config: HookConfig; received: Received }) {
  const t = useTranslations('HookNotice');
  const ui = useTranslations('Ui');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const { app, events } = config;
  const { since, setSince, lastAt, problem } = received;
  const url = `/api/notices/${noticeId}/address`;

  useEffect(() => {
    let stale = false;
    void getJson<{ address: string; since: number }>(url, ui('loadFailed')).then(
      (data) => {
        if (stale) return;
        setAddress(data.address);
        setSince(data.since);
      },
      (e) => !stale && setError(reason(e, ui('loadFailed'))),
    );
    return () => {
      stale = true;
    };
  }, [url, ui, setSince]);

  const change = async () => {
    setBusy(true);
    const next = await sendJson<{ address: string; since: number }>(url, 'POST', {}, t('changeFailed'));
    setBusy(false);
    if (!next) return;
    setAddress(next.address);
    setSince(next.since);
    received.reload();
    setChanging(false);
    toast.success(t('changed'));
  };

  const boxes = events.map((x) => (app === 'gitee' ? GITEE_BOX : GITHUB_BOX)[x]).filter(Boolean).join(t('comma'));
  // 换地址以前收到的不算，不然会忘了去对方那里改
  const connected = lastAt > since;
  /** 照着填：对方页面上的哪一格，填什么 */
  const fill: [string, string, boolean?][] =
    app === 'github'
      ? [['Payload URL', address, true], ['Content type', 'application/json'], ['Which events…', `Let me select individual events → ${boxes}`]]
      : app === 'gitee'
        ? [['URL', address, true], [t('fill.events'), boxes]]
        : app === 'jinshuju'
          ? [[t('fill.when'), t('fill.newData')], [t('fill.how'), t('fill.webhook')], [t('fill.target'), address, true]]
          : app === 'feishu'
            ? [[t('fill.method'), 'POST'], [t('fill.url'), address, true], [t('fill.headers'), 'Content-Type: application/json'], [t('fill.body'), String(t.raw('feishuBody')), true]]
            : [[t('fill.try'), `curl -X POST '${address}' -H 'Content-Type: application/json' -d '${String(t.raw('curlBody'))}'`, true]];

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="hook-address">{t('address')}</Label>
        <div className="flex gap-2">
          <Input id="hook-address" readOnly value={address} placeholder={ui('loading')} className="min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.target.select()} />
          <CopyButton text={address} label={t('copyAddress')} />
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <p className="text-xs text-muted-foreground">
          {t('addressHint')}{' '}
          <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setChanging(true)}>
            {t('change')}
          </button>
        </p>
      </div>

      <section className="space-y-3 rounded-xl border border-border bg-sunken p-4" aria-label={t('howTo')}>
        <h3 className="text-sm font-medium">{t('howTo')}</h3>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          {Array.from({ length: STEPS[app] }, (_, i) => (
            <li key={i}>{t(`steps.${app}.${i + 1}` as Parameters<typeof t>[0])}</li>
          ))}
        </ol>
        {address ? (
          <dl className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
            {fill.map(([label, text, copy]) => (
              <div key={label} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <dt className="w-28 shrink-0 text-xs font-medium text-muted-foreground">{label}</dt>
                <dd className="flex min-w-0 flex-1 basis-52 items-center gap-2">
                  <span className={copy ? 'min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs' : 'min-w-0 flex-1 break-words'}>{text}</span>
                  {copy ? <CopyButton text={text} label={t('copyOne', { name: label })} /> : null}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="text-xs text-muted-foreground">{t(`note.${app}`)}</p>
      </section>

      <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
        {problem ? (
          <>
            <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 flex-1 break-words font-medium text-destructive">{problem}</span>
            {received.waiting ? null : (
              <Button type="button" variant="outline" size="sm" onClick={received.reload}>
                {t('recheck')}
              </Button>
            )}
          </>
        ) : connected ? (
          <>
            <CircleCheck className="size-4 shrink-0 text-success" aria-hidden />
            <span>{t.rich('connected', { datetime: () => <LocalTime value={lastAt} /> })}</span>
            {received.choosing && !received.waiting ? (
              <Button type="button" variant="outline" size="sm" onClick={received.reload}>
                {t('waitMore')}
              </Button>
            ) : null}
            <span className="basis-full text-xs text-muted-foreground">{t('gather')}</span>
          </>
        ) : received.waiting ? (
          <>
            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            <span className="text-muted-foreground">{t('waiting')}</span>
          </>
        ) : (
          <>
            <span className="text-muted-foreground">{t('stillWaiting')}</span>
            <Button type="button" variant="outline" size="sm" onClick={received.reload}>
              {t('waitMore')}
            </Button>
          </>
        )}
      </div>

      <Overlay isOpen={changing} onClose={() => setChanging(false)} title={t('change')}>
        <div className="space-y-5">
          <p className="text-sm">{t('changeText')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setChanging(false)}>
              {ui('cancel')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void change()}>
              {t('change')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
