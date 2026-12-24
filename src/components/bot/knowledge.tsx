'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { FileUp, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Textarea } from '@/components/ui/textarea';
import type { DocumentInput, DocumentSummary } from '@/lib/bots/knowledge';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';

type Limits = { documents: number; charsPerDocument: number; charsPerBot: number };
type Library = { documents: DocumentSummary[]; limits: Limits };

/** Windows 上存的中文文本常常是 GBK */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

function DocumentForm({
  initial,
  maxChars,
  onSave,
  onCancel,
}: {
  initial: DocumentInput;
  maxChars: number;
  onSave: (input: DocumentInput) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('Knowledge');
  const format = useFormatter();
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    // 一个字最多占 4 个字节
    const content = picked.size > maxChars * 4 ? null : (await readText(picked)).trim();
    if (content === null || content.length > maxChars) {
      setError(t('fileTooLong', { max: format.number(maxChars) }));
      return;
    }
    if (content.includes('\0')) {
      setError(t('fileNotText'));
      return;
    }
    setError('');
    setForm({ name: form.name || picked.name.replace(/\.[^.]+$/, '').slice(0, 100), content });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await onSave(form);
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="doc-name">{t('name')}</Label>
        <Input
          id="doc-name"
          required
          maxLength={100}
          value={form.name}
          placeholder={t('namePlaceholder')}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="doc-content">{t('content')}</Label>
          <Button type="button" variant="outline" size="sm" onClick={() => file.current?.click()}>
            <FileUp className="mr-2 size-4" aria-hidden />
            {t('import')}
          </Button>
          <input ref={file} type="file" hidden accept=".txt,.md,.markdown,.csv,text/plain" onChange={importFile} />
        </div>
        <Textarea
          id="doc-content"
          required
          rows={12}
          maxLength={maxChars}
          value={form.content}
          placeholder={t('contentPlaceholder')}
          onChange={(e) => setForm({ ...form, content: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">{t('contentHint')}</p>
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

type Dialog =
  | { type: 'add' }
  | { type: 'edit'; id: string; document: DocumentInput }
  | { type: 'delete'; id: string; name: string }
  | null;

/** 机器人的资料库：AI 回答时从这里找内容 */
export function Knowledge({ botId, canEdit }: { botId: string; canEdit: boolean }) {
  const t = useTranslations('Knowledge');
  const format = useFormatter();
  const base = `/api/bots/${encodeURIComponent(botId)}/documents`;
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: 'no-store' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) {
      setLibrary(data);
      setError('');
    } else {
      setError(errorText(data, t('loadFailed')));
    }
  }, [base, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const done = async (message: string) => {
    toast.success(message);
    setDialog(null);
    await load();
  };

  const edit = async (id: string) => {
    setBusy(true);
    const res = await fetch(`${base}/${encodeURIComponent(id)}`, { cache: 'no-store' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) setDialog({ type: 'edit', id, document: { name: data.document.name, content: data.document.content } });
    else toast.error(errorText(data, t('loadFailed')));
    setBusy(false);
  };

  const remove = async (id: string) => {
    setBusy(true);
    if (await sendJson(`${base}/${encodeURIComponent(id)}`, 'DELETE', undefined, t('deleteFailed'))) await done(t('deleted'));
    setBusy(false);
  };

  const used = library?.documents.reduce((sum, d) => sum + d.chars, 0) ?? 0;

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-prose text-sm text-muted-foreground">{t('hint')}</p>
          {canEdit && library ? (
            <Button type="button" size="sm" onClick={() => setDialog({ type: 'add' })}>
              <Plus className="mr-2 size-4" aria-hidden />
              {t('add')}
            </Button>
          ) : null}
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {library?.documents.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('empty')}</p>
        ) : null}
        <ul className="divide-y divide-border">
          {library?.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="break-words text-sm font-medium">{d.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t.rich('meta', { chars: format.number(d.chars), time: () => <LocalTime value={d.updatedAt} /> })}
                </p>
              </div>
              {canEdit ? (
                <div className="flex shrink-0 gap-1">
                  <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={t('edit')} title={t('edit')} onClick={() => void edit(d.id)}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={t('delete')} title={t('delete')} onClick={() => setDialog({ type: 'delete', id: d.id, name: d.name })}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {library && library.documents.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('usage', { used: format.number(used), max: format.number(library.limits.charsPerBot) })}
          </p>
        ) : null}
      </CardContent>

      <Overlay isOpen={dialog !== null} onClose={() => setDialog(null)} title={dialog ? t(`title.${dialog.type}`) : undefined}>
        {dialog?.type === 'delete' ? (
          <div className="space-y-4">
            <p className="text-sm">{t('deleteConfirm', { name: dialog.name })}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove(dialog.id)}>
                {t('delete')}
              </Button>
            </div>
          </div>
        ) : dialog && library ? (
          <DocumentForm
            initial={dialog.type === 'edit' ? dialog.document : { name: '', content: '' }}
            maxChars={library.limits.charsPerDocument}
            onCancel={() => setDialog(null)}
            onSave={async (input) => {
              const ok =
                dialog.type === 'edit'
                  ? await sendJson(`${base}/${encodeURIComponent(dialog.id)}`, 'PUT', input, t('saveFailed'))
                  : await sendJson(base, 'POST', input, t('saveFailed'));
              if (ok) await done(t('saved'));
            }}
          />
        ) : null}
      </Overlay>
    </Card>
  );
}
