'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { CopyPart, CopyPreview, CopyResult } from '@/lib/bots/copy-setup';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { PlatformMark } from './platform-mark';

/** 可以带过来的机器人，都是自己的 */
export type CopySource = { id: string; name: string; platform: string };

const PARTS: CopyPart[] = ['usual', 'documents', 'cases', 'phrases', 'settings', 'groups'];

/** 从自己的另一个机器人带一份设置过来 */
function CopyDialog({ botId, sources, onState, onClose }: { botId: string; sources: CopySource[]; onState: (state: 'idle' | 'busy' | 'done') => void; onClose: () => void }) {
  const t = useTranslations('CopySetup');
  const url = `/api/bots/${encodeURIComponent(botId)}/copy`;
  const [from, setFrom] = useState(sources[0].id);
  const [preview, setPreview] = useState<(CopyPreview & { of: string }) | null>(null);
  const [chosen, setChosen] = useState<CopyPart[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CopyResult | null>(null);
  useEffect(() => {
    let stale = false;
    setError('');
    void getJson<CopyPreview>(`${url}?from=${encodeURIComponent(from)}`, t('loadFailed')).then(
      (data) => {
        if (stale) return;
        setPreview({ ...data, of: from });
        // 会换掉这边已经设好的，要自己勾
        setChosen(PARTS.filter((part) => data.counts[part] > 0 && !(part in data.replaces && data.replaces[part as keyof CopyPreview['replaces']])));
      },
      (e) => !stale && setError(reason(e, t('loadFailed'))),
    );
    return () => {
      stale = true;
    };
  }, [url, from, t]);
  const ready = preview?.of === from ? preview : null;
  const replaced = (part: CopyPart) => Boolean(ready && part in ready.replaces && ready.replaces[part as keyof CopyPreview['replaces']]);

  const copy = async () => {
    setBusy(true);
    onState('busy');
    const done = await sendJson<CopyResult>(url, 'POST', { from, parts: chosen }, t('failed'));
    setResult(done);
    setBusy(false);
    // 没有收到结果时可能也带了一部分，关掉后一样重新载入
    onState('done');
  };

  if (result) {
    const copied = PARTS.filter((part) => result.copied[part]);
    return (
      <div className="space-y-4 text-sm" role="status">
        {copied.length > 0 ? (
          <>
          <p className="font-medium">{t('copied')}</p>
          <ul className="list-disc space-y-1 pl-4">
            {copied.map((part) => (
              <li key={part}>{t(`done.${part}`, { count: result.copied[part]! })}</li>
            ))}
          </ul>
          </>
        ) : (
          <p>{t('nothing')}</p>
        )}
        {result.same > 0 ? <p className="text-muted-foreground">{t('same', { count: result.same })}</p> : null}
        {result.limit ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-warning">{result.limit}</p> : null}
        {result.notes.length > 0 ? (
          <div className="space-y-2 rounded-xl bg-warning-soft px-4 py-3 text-warning">
            <p className="font-medium">{t('look')}</p>
            <ul className="list-disc space-y-1 pl-4">
              {result.notes.map((note, i) => (
                <li key={i} className="break-words">{t(`note.${note.why}`, { name: note.name })}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" onClick={onClose}>
            {t('close')}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="copy-from">{t('from')}</Label>
        <Select value={from} onValueChange={setFrom} disabled={busy}>
          <SelectTrigger id="copy-from">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sources.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                <span className="flex min-w-0 items-center gap-2">
                  <PlatformMark platform={x.platform} className="size-5" />
                  <span className="truncate">{x.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error ? <ErrorAlert error={error} /> : null}
      {!ready && !error ? <LoadingBlock label={t('loading')} lines={4} /> : null}
      {ready ? (
        <fieldset disabled={busy} className="divide-y divide-border rounded-xl border border-border">
          <legend className="sr-only">{t('what')}</legend>
          {PARTS.filter((part) => ready.counts[part] > 0).map((part) => (
            <label key={part} className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-primary"
                checked={chosen.includes(part)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, part] : chosen.filter((x) => x !== part))}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{t(`part.${part}`, { count: ready.counts[part] })}</span>
                <span className="block text-[13px] text-muted-foreground">{t(`partHint.${part}`)}</span>
                {replaced(part) ? <span className="block text-[13px] text-warning">{t('replaces')}</span> : null}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button type="button" disabled={busy || !ready || chosen.length === 0} onClick={() => void copy()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('copy')}
        </Button>
      </div>
    </div>
  );
}

export function CopySetup({ botId, sources, onCopied, size, blocked }: { botId: string; sources: CopySource[]; /** 有没保存的修改：带过来会重新载入，修改就没了 */ blocked?: boolean; /** 带过来了，页面要重新载入 */ onCopied: () => void; size?: 'sm' }) {
  const t = useTranslations('CopySetup');
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const close = () => {
    // 还在带的时候关掉，就看不到结果了
    if (state === 'busy') return;
    setOpen(false);
    if (state === 'done') onCopied();
    setState('idle');
  };
  return (
    <>
      <Button type="button" variant="outline" size={size} className="shrink-0" onClick={() => (blocked ? toast.error(t('blocked')) : setOpen(true))}>
        <Copy aria-hidden />
        {t('open')}
      </Button>
      <Overlay isOpen={open} onClose={close} title={t('title')}>
        <CopyDialog botId={botId} sources={sources} onState={setState} onClose={close} />
      </Overlay>
    </>
  );
}
