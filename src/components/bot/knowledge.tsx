'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { FileUp, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { Textarea } from '@/components/ui/textarea';
import { IMPORT_ACCEPT, type ImportedDocument, type ImportError } from '@/lib/bots/import-document';
import type { DocumentInput, DocumentSummary } from '@/lib/bots/knowledge';
import type { DocumentSource } from '@/lib/bots/shared-documents';
import type { UnansweredQuestion } from '@/lib/bots/unanswered';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';
import { Switch } from '@/components/ui/switch';
import { AnswerForm } from './answer-form';
import { PlatformMark } from './platform-mark';

type Limits = { documents: number; charsPerDocument: number; charsPerBot: number };
type Library = { documents: DocumentSummary[]; limits: Limits; sources: DocumentSource[] };

/** 没写名称时，用内容的第一行 */
const titleOf = (content: string) => (content.trim().split('\n')[0] ?? '').replace(/^(#+|问[：:]|Q[：:])\s*/i, '').slice(0, 30);

const readDraft = (key: string): DocumentInput | null => {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

function DocumentForm({
  initial,
  maxChars,
  pageApi,
  draftKey,
  onSave,
  onCancel,
}: {
  initial: DocumentInput;
  maxChars: number;
  /** 读取网页的接口；修改已有资料时不传，也就不显示导入 */
  pageApi?: string;
  /** 还没保存的内容记在这个名字下，不小心离开了再打开还在 */
  draftKey: string;
  onSave: (input: DocumentInput) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('Knowledge');
  const format = useFormatter();
  // 名称本来就是取的第一行：内容改了，名称跟着改
  const [form, setForm] = useState<DocumentInput>(() => readDraft(draftKey) ?? (initial.name && initial.name === titleOf(initial.content) ? { ...initial, name: '' } : initial));
  useEffect(() => {
    if (form.content !== initial.content || form.name !== initial.name) sessionStorage.setItem(draftKey, JSON.stringify(form));
  }, [draftKey, form, initial]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [reading, setReading] = useState<'file' | 'page' | null>(null);
  const file = useRef<HTMLInputElement>(null);

  /** 已经写了内容时接在后面 */
  const fill = (imported: ImportedDocument) => {
    const content = [form.content.trim(), imported.content].filter(Boolean).join('\n\n');
    if (!imported.content) return setError(t('importError.empty'));
    if (content.length > maxChars) return setError(t('importError.tooLarge', { max: format.number(maxChars) }));
    setForm({ name: form.name || imported.name.slice(0, 100), content });
  };

  const fromFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setError('');
    setReading('file');
    try {
      const { importFile } = await import('@/lib/bots/import-document');
      fill(await importFile(picked, maxChars));
    } catch (e) {
      const code = (e as { code?: ImportError }).code ?? 'unreadable';
      setError(t(`importError.${code}`, { max: format.number(maxChars) }));
    }
    setReading(null);
  };

  const fromPage = async () => {
    const address = url.trim();
    if (!address || !pageApi) return;
    setError('');
    setReading('page');
    try {
      const res = await fetch(pageApi, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: /^https?:\/\//i.test(address) ? address : `https://${address}` }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        const { htmlToDocument } = await import('@/lib/bots/import-document');
        fill(data.html ? htmlToDocument(data.text) : { name: '', content: data.text.trim() });
        setUrl('');
      } else {
        setError(errorText(data, t('importError.unreadable')));
      }
    } catch {
      setError(t('importError.unreadable'));
    }
    setReading(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await onSave({ ...form, name: form.name.trim() || titleOf(form.content) });
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {pageApi ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={reading !== null} onClick={() => file.current?.click()}>
            {reading === 'file' ? <Loader2 className="animate-spin" aria-hidden /> : <FileUp aria-hidden />}
            {t('importFile')}
          </Button>
          <input ref={file} type="file" hidden accept={IMPORT_ACCEPT} onChange={fromFile} />
          <div className="flex min-w-0 flex-1 basis-56 gap-2">
            <Input
              value={url}
              inputMode="url"
              aria-label={t('pageUrl')}
              placeholder={t('pageUrl')}
              disabled={reading !== null}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void fromPage();
              }}
            />
            <Button type="button" variant="outline" disabled={reading !== null || !url.trim()} onClick={() => void fromPage()}>
              {reading === 'page' ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('readPage')}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="doc-content">{t('content')}</Label>
        <Textarea
          id="doc-content"
          disabled={reading !== null}
          required
          rows={8}
          maxLength={maxChars}
          value={form.content}
          placeholder={t('contentPlaceholder')}
          onChange={(e) => setForm({ ...form, content: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">{t('contentHint')}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="doc-name">{t('name')}</Label>
        <Input
          id="doc-name"
          disabled={reading !== null}
          maxLength={100}
          value={form.name}
          placeholder={titleOf(form.content) || t('namePlaceholder')}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => {
            sessionStorage.removeItem(draftKey);
            onCancel();
          }}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy || reading !== null}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/** 先露出几个，其余点开再看 */
const SHOWN_QUESTIONS = 3;

type Dialog =
  | { type: 'answer'; id: string; question: string }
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

  const questionsBase = `/api/bots/${encodeURIComponent(botId)}/unanswered`;
  const [questions, setQuestions] = useState<UnansweredQuestion[]>([]);
  const [allQuestions, setAllQuestions] = useState(false);

  const load = useCallback(async () => {
    const getQuestions = async () => {
      const res = await fetch(questionsBase, { cache: 'no-store' }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      // 读不到时不影响管理资料
      setQuestions(data?.questions ?? []);
    };
    void getQuestions();
    const res = await fetch(base, { cache: 'no-store' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) {
      setLibrary(data);
      setError('');
    } else {
      setError(errorText(data, t('loadFailed')));
    }
  }, [base, questionsBase, t]);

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

  const ignore = async (id: string) => {
    setBusy(true);
    if (await sendJson(`${questionsBase}/${encodeURIComponent(id)}`, 'DELETE', undefined, t('saveFailed'))) {
      setQuestions((list) => list.filter((q) => q.id !== id));
    }
    setBusy(false);
  };

  const share = async (from: string, on: boolean) => {
    setBusy(true);
    const data = await sendJson<{ sources: DocumentSource[] }>(`${base}/shared`, 'PUT', { from, on }, t('saveFailed'));
    if (data) setLibrary((now) => now && { ...now, sources: data.sources });
    setBusy(false);
  };

  const used = library?.documents.reduce((sum, d) => sum + d.chars, 0) ?? 0;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-sm font-semibold">{t('heading')}</h3>
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
        </div>
        {canEdit && library ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ type: 'add' })}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        ) : null}
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {canEdit && questions.length > 0 ? (
        <div className="space-y-2 rounded-lg bg-muted p-4">
          <h4 className="text-sm font-medium">{t('unanswered', { count: questions.length })}</h4>
          <ul className="divide-y divide-border">
            {(allQuestions ? questions : questions.slice(0, SHOWN_QUESTIONS)).map((q) => (
              <li key={q.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                <p className="min-w-0 flex-1 basis-48 break-words text-sm">
                  {q.question}
                  {q.times > 1 ? <span className="ml-2 whitespace-nowrap text-xs text-muted-foreground">{t('times', { count: q.times })}</span> : null}
                </p>
                <div className="flex shrink-0 gap-1">
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDialog({ type: 'answer', id: q.id, question: q.question })}>
                    {t('answer')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void ignore(q.id)}>
                    {t('ignore')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {!allQuestions && questions.length > SHOWN_QUESTIONS ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAllQuestions(true)}>
              {t('showAll')}
            </Button>
          ) : null}
        </div>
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

      {library && library.sources.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-4">
          <h4 className="text-sm font-medium">{t('shared')}</h4>
          <p className="text-[13px] text-muted-foreground">{t('sharedHint')}</p>
          <ul>
            {library.sources.map((x) => (
              <li key={x.id}>
                <label className="flex min-h-11 items-center gap-3 py-1.5 text-sm">
                  <PlatformMark platform={x.platform} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{x.name}</span>
                    <span className="block text-xs text-muted-foreground">{t('sharedMeta', { count: x.documents, chars: format.number(x.chars) })}</span>
                  </span>
                  <Switch checked={x.used} disabled={busy || !canEdit} aria-label={t('sharedToggle', { name: x.name })} onCheckedChange={(on) => void share(x.id, on)} />
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <Overlay isOpen={dialog !== null} onClose={() => setDialog(null)} title={dialog ? t(`title.${dialog.type}`) : ''}>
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
        ) : dialog?.type === 'answer' ? (
          <AnswerForm
            question={dialog.question}
            onCancel={() => setDialog(null)}
            onSave={async (input) => {
              if (await sendJson(`${questionsBase}/${encodeURIComponent(dialog.id)}`, 'POST', input, t('saveFailed'))) await done(t('answered'));
            }}
          />
        ) : dialog && library ? (
          <DocumentForm
            initial={dialog.type === 'edit' ? dialog.document : { name: '', content: '' }}
            maxChars={library.limits.charsPerDocument}
            draftKey={`knowledge:${botId}:${dialog.type === 'edit' ? dialog.id : 'new'}`}
            pageApi={dialog.type === 'add' ? `${base}/page` : undefined}
            onCancel={() => setDialog(null)}
            onSave={async (input) => {
              const ok =
                dialog.type === 'edit'
                  ? await sendJson(`${base}/${encodeURIComponent(dialog.id)}`, 'PUT', input, t('saveFailed'))
                  : await sendJson(base, 'POST', input, t('saveFailed'));
              if (!ok) return;
              sessionStorage.removeItem(`knowledge:${botId}:${dialog.type === 'edit' ? dialog.id : 'new'}`);
              await done(t('saved'));
            }}
          />
        ) : null}
      </Overlay>
    </section>
  );
}
