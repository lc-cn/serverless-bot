'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';

type Person = { userId: string; name: string | null };

/** 一个群里信任的人：不查他们 */
export function TrustedPeople({ botId, communityId, canEdit }: { botId: string; communityId: string; canEdit: boolean }) {
  const t = useTranslations('Groups.cleanup.trusted');
  const d = useTranslations('Groups.data');
  const [trusted, setTrusted] = useState<Person[] | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/bots/${encodeURIComponent(botId)}/groups`;
  const community = encodeURIComponent(communityId);
  useEffect(() => {
    let gone = false;
    getJson<{ trusted: Person[] }>(`${base}/cleanup/trusted?community=${community}`, '').then(
      (x) => !gone && setTrusted(x.trusted),
      () => !gone && setTrusted([]),
    );
    return () => {
      gone = true;
    };
  }, [base, community]);

  const change = async ({ userId, name }: Person, on: boolean) => {
    setBusy(true);
    const done = await sendJson<{ trusted: Person[] }>(`${base}/cleanup/trusted`, 'PUT', { communityId, userId, name: name ?? undefined, on }, t('failed'));
    setBusy(false);
    if (!done) return;
    setTrusted(done.trusted);
    setFound(null);
    setQuery('');
  };
  const find = async () => {
    setBusy(true);
    const some = await getJson<{ members: Person[] }>(`${base}/members?community=${community}&q=${encodeURIComponent(query.trim())}`, '').catch(() => ({ members: [] }));
    setFound(some.members.filter((x) => !trusted?.some((y) => y.userId === x.userId)));
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t('title')}</p>
      <p className="text-xs text-muted-foreground">{t('hint')}</p>
      {trusted?.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {trusted.map((x) => (
            <li key={x.userId} className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-muted px-2 text-[13px]">
              <span className="min-w-0 truncate py-1">{x.name || x.userId}</span>
              {canEdit ? (
                <button
                  type="button"
                  className="-mr-2 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-10"
                  disabled={busy}
                  aria-label={t('remove', { name: x.name || x.userId })}
                  title={t('remove', { name: x.name || x.userId })}
                  onClick={() => void change(x, false)}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) void find();
          }}
        >
          <Input
            className="min-w-0 flex-1"
            value={query}
            maxLength={100}
            autoComplete="off"
            aria-label={d('search')}
            placeholder={d('search')}
            onChange={(e) => {
              setQuery(e.target.value);
              setFound(null);
            }}
          />
          <Button type="submit" variant="outline" size="icon" title={d('find')} aria-label={d('find')} disabled={busy || !query.trim()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
          </Button>
        </form>
      ) : null}
      {found ? (
        found.length ? (
          <ul className="max-h-48 overflow-y-auto rounded-lg border">
            {found.map((x) => (
              <li key={x.userId}>
                <button type="button" className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" disabled={busy} onClick={() => void change(x, true)}>
                  <span className="min-w-0 flex-1 truncate">{x.name || x.userId}</span>
                  <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground" role="status">
            {d('nobody')}
          </p>
        )
      ) : null}
    </div>
  );
}
