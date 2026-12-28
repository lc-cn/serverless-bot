'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { CircleCheck, Loader2 } from 'lucide-react';
import type { WebChatDomainState } from '@/app/api/bots/[bot_id]/web-chat/domain/route';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';

const RETRY_MS = 10_000;
/** 等这么久还打不开，多半是解析改了，或者域名不让这家机构发证书 */
const SLOW_MS = 5 * 60_000;

/** 没开这个功能或没读到时返回 null，页面上就没有这一项 */
export function useWebChatDomain(botId: string) {
  const url = `/api/bots/${encodeURIComponent(botId)}/web-chat/domain`;
  const [state, setState] = useState<WebChatDomainState | null>(null);
  /** 证书办好、能打开的域名 */
  const [ready, setReady] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    getJson<WebChatDomainState>(url, '').then((data) => !stale && setState(data), () => undefined);
    return () => {
      stale = true;
    };
  }, [url]);

  /** 等了很久还没办好的域名 */
  const [slow, setSlow] = useState<string | null>(null);

  const waitingFor = state?.saved?.verified && state.saved.domain !== ready ? state.saved.domain : null;
  useEffect(() => {
    if (!waitingFor) return;
    let timer: ReturnType<typeof setTimeout>;
    let stale = false;
    const since = Date.now();
    const look = async () => {
      // 证书还没有时浏览器连不上，这里会失败
      const ok = document.hidden ? false : await fetch(`https://${waitingFor}/api/webchat/${encodeURIComponent(botId)}/config`, { cache: 'no-store' }).then((res) => res.ok, () => false);
      if (stale) return;
      if (ok) setReady(waitingFor);
      else {
        if (Date.now() - since > SLOW_MS) setSlow(waitingFor);
        timer = setTimeout(look, RETRY_MS);
      }
    };
    void look();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [botId, waitingFor]);

  const saved = state?.saved ?? null;
  return { url, state: state?.target ? state : null, setState: useCallback((next: WebChatDomainState) => setState(next), []), ready: saved?.verified && saved.domain === ready, slow: waitingFor !== null && waitingFor === slow };
}

/** 用商家自己的域名打开聊天页 */
export function WebChatDomain({ canEdit, url, state, setState, ready, slow }: { canEdit: boolean } & ReturnType<typeof useWebChatDomain>) {
  const t = useTranslations('WebChatTab.domain');
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  if (!state || (!state.saved && !canEdit)) return null;
  const { saved, target } = state;

  const send = async (method: 'PUT' | 'POST', body?: { domain: string }) => {
    setBusy(true);
    const next = await sendJson<WebChatDomainState>(url, method, body, t('failed'));
    setBusy(false);
    if (!next) return;
    setState(next);
    setEditing(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send('PUT', { domain: text });
  };

  return (
    <div className="space-y-3 border-t border-border pt-5">
      <div>
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <p className="text-xs text-muted-foreground">{t('hint')}</p>
      </div>
      {!saved || editing ? (
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
          <Label htmlFor="web-chat-domain" className="sr-only">
            {t('title')}
          </Label>
          <Input id="web-chat-domain" className="min-w-0 basis-full sm:max-w-sm sm:basis-auto sm:flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="chat.example.com" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={300} required />
          <Button type="submit" disabled={busy || !text.trim()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('next')}
          </Button>
          {editing ? (
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
          ) : null}
        </form>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <code className="rounded-lg bg-muted px-3 py-2 text-sm wrap-anywhere">{saved.domain}</code>
            <p role="status" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              {ready ? <CircleCheck className="size-4 text-success" aria-hidden /> : saved.verified ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {t(ready ? 'ready' : saved.verified ? 'issuing' : 'waiting')}
            </p>
            {canEdit ? (
              <span className="flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setText(saved.domain);
                    setEditing(true);
                  }}
                >
                  {t('change')}
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void send('PUT', { domain: '' })}>
                  {t('remove')}
                </Button>
              </span>
            ) : null}
          </div>
          {saved.verified && !slow ? null : (
            <div className="space-y-3">
              <p className="text-sm">{t(slow ? 'slow' : 'how')}</p>
              <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
                {([['type', 'CNAME'], ['name', saved.domain], ['value', target!]] as const).map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="text-muted-foreground">{t(key)}</dt>
                    <dd className="flex min-w-0 items-center gap-2">
                      <code className="min-w-0 rounded-lg bg-muted px-3 py-2 wrap-anywhere">{value}</code>
                      {key === 'type' ? null : <CopyButton text={value} label={t('copy', { what: t(key) })} />}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">{t('cdn')}</p>
              {saved.problem ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {saved.problem.kind === 'elsewhere' ? t('problem.elsewhere', { found: saved.problem.found }) : t(`problem.${saved.problem.kind}`)}
                </p>
              ) : null}
              {canEdit ? (
                <Button type="button" disabled={busy} onClick={() => void send('POST')}>
                  {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                  {t('check')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
