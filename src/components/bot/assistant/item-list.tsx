'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Trash2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LocalTime } from '@/components/ui/local-time';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from '../settings-group';

type Shown = { id: string; text: string | null; source: string | null; at: number | null; createdAt: number };

/** 要做的，或者记下的。设和改都在聊天里，这里能看、能删 */
export function ItemList({ url, kind, icon, zone, active, canEdit }: { url: string; kind: 'todo' | 'note'; icon: LucideIcon; zone: string; active: boolean; canEdit: boolean }) {
  const t = useTranslations(`Assistant.${kind}`);
  const c = useTranslations('Assistant');
  const [data, setData] = useState<{ items: Shown[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await getJson(`${url}/items?kind=${kind}`, c('loadFailed')));
      setError('');
    } catch (e) {
      setError(reason(e, c('loadFailed')));
    }
  }, [url, kind, c]);
  // 每次切回来都重新读：刚才可能在聊天里加了
  useEffect(() => {
    if (!active) return;
    void load();
    const back = () => void (document.hidden || load());
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [active, load]);
  const remove = async (id: string) => {
    setBusy(id);
    if (await sendJson(`${url}/items/${encodeURIComponent(id)}`, 'DELETE', undefined, c('failed'))) await load();
    setBusy('');
  };
  return (
    <SettingsGroup icon={icon} title={t('title')} hint={t('hint')}>
      {error ? <ErrorAlert error={error} /> : null}
      {!data ? (
        error ? null : <LoadingBlock label={c('loading')} />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {data.items.map((x) => (
            <li key={x.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <p className="text-sm break-words whitespace-pre-wrap">{x.text ?? c('unreadable')}</p>
                {kind === 'note' || x.at ? (
                  <p className="text-xs text-muted-foreground">
                    <LocalTime value={kind === 'note' ? x.createdAt : x.at!} zone={zone} />
                  </p>
                ) : null}
              </div>
              {canEdit ? (
                <Button type="button" size="icon" variant="ghost" disabled={busy !== ''} aria-label={c('deleteItem', { name: x.text ?? '' })} title={c('delete')} onClick={() => void remove(x.id)}>
                  <Trash2 aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.items.length ? <p className="text-xs text-muted-foreground">{c('more', { count: data.total - data.items.length })}</p> : null}
    </SettingsGroup>
  );
}
