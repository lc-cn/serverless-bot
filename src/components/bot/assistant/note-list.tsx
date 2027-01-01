'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { NotebookPen, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LocalTime } from '@/components/ui/local-time';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Textarea } from '@/components/ui/textarea';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from '../settings-group';

type Note = { id: string; text: string | null; seq: number; createdAt: number };

/** 这么多条以后才要找 */
const SEARCH_FROM = 6;
const MAX_LENGTH = 6000;

/** 记下的：能找、能改、能删 */
export function NoteList({ url, zone, active, canEdit }: { url: string; zone: string; active: boolean; canEdit: boolean }) {
  const t = useTranslations('Assistant.note');
  const c = useTranslations('Assistant');
  const [data, setData] = useState<{ items: Note[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  /** now：改的时候别处先改过了，现在存着的是这样 */
  const [editing, setEditing] = useState<{ id: string; seq: number; text: string; now?: string | null } | null>(null);
  /** 点了一次删除，等再点一次 */
  const [asking, setAsking] = useState('');
  const [words, setWords] = useState('');
  /** 条数多过才有得找，找的时候剩几条都留着 */
  const [many, setMany] = useState(false);
  const wanted = useRef('');
  const load = useCallback(async (): Promise<Note[] | null> => {
    wanted.current = words;
    try {
      const read = await getJson<{ items: Note[]; total: number }>(`${url}/items?kind=note&q=${encodeURIComponent(words)}`, c('loadFailed'));
      // 又打了别的字，这次的结果不要了
      if (wanted.current !== words) return null;
      setData(read);
      if (!words) setMany(read.total >= SEARCH_FROM);
      setError('');
      return read.items;
    } catch (e) {
      setError(reason(e, c('loadFailed')));
      return null;
    }
  }, [url, c, words]);
  // 停下来再找
  useEffect(() => {
    const timer = setTimeout(() => setWords(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  // 每次切回来都重新读：刚才可能在聊天里加了
  useEffect(() => {
    if (!active) return;
    void load();
    const back = () => void (document.hidden || load());
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [active, load]);

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    const ok = await sendJson(`${url}/items/${encodeURIComponent(editing.id)}`, 'PATCH', { text: editing.text, seq: editing.seq }, c('failed'));
    const items = await load();
    const found = items?.find((x) => x.id === editing.id);
    if (ok !== null) setEditing(null);
    // 打好的字留着，再点一次保存就盖掉别处改的
    else if (found && found.seq !== editing.seq) setEditing({ ...editing, seq: found.seq, now: found.text });
    setBusy(false);
  };
  const remove = async (id: string) => {
    setBusy(true);
    await sendJson(`${url}/items/${encodeURIComponent(id)}`, 'DELETE', undefined, c('failed'));
    await load();
    setAsking('');
    setBusy(false);
  };

  const shown = data?.items ?? [];
  return (
    <SettingsGroup icon={NotebookPen} title={t('title')} hint={t('hint')}>
      {error ? <ErrorAlert error={error} /> : null}
      {many ? <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('search')} aria-label={t('search')} /> : null}
      {!data ? (
        error ? null : <LoadingBlock label={c('loading')} />
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{words ? t('notFound') : t('empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((x) => (
            <li key={x.id} className="py-2.5 first:pt-0 last:pb-0">
              {editing?.id === x.id ? (
                <div className="space-y-2">
                  <Textarea autoFocus rows={3} maxLength={MAX_LENGTH} value={editing.text} aria-label={t('edit')} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                  {editing.now ? <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{t('changedTo', { text: editing.now })}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={busy || !editing.text.trim()} onClick={() => void save()}>
                      {t('save')}
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing(null)}>
                      {c('cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-1">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-6 text-sm break-words whitespace-pre-wrap">{x.text ?? c('unreadable')}</p>
                    <p className="text-xs text-muted-foreground">
                      <LocalTime value={x.createdAt} zone={zone} />
                    </p>
                  </div>
                  {!canEdit ? null : asking === x.id ? (
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking('')}>
                        {c('cancel')}
                      </Button>
                      <Button type="button" size="sm" variant="destructive" autoFocus disabled={busy} onClick={() => void remove(x.id)}>
                        {c('delete')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      {x.text === null ? null : (
                        <Button type="button" size="icon" variant="ghost" disabled={busy} aria-label={`${t('edit')}: ${x.text.slice(0, 40)}`} title={t('edit')} onClick={() => setEditing({ id: x.id, seq: x.seq, text: x.text! })}>
                          <Pencil aria-hidden />
                        </Button>
                      )}
                      <Button type="button" size="icon" variant="ghost" disabled={busy} aria-label={c('deleteItem', { name: (x.text ?? '').slice(0, 40) })} title={c('delete')} onClick={() => setAsking(x.id)}>
                        <Trash2 aria-hidden />
                      </Button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.items.length ? <p className="text-xs text-muted-foreground">{c('more', { count: data.total - data.items.length })}</p> : null}
    </SettingsGroup>
  );
}
