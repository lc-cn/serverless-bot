'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';

type Member = { userId: string; name: string };

/** 删掉一个群的记录，或者群里一个人的（他来要求时） */
export function DeleteData({ botId, community, onDone, onClose }: { botId: string; community: { id: string; name: string }; onDone: () => void; onClose: () => void }) {
  const t = useTranslations('Groups.data');
  const [what, setWhat] = useState<'member' | 'all'>('member');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Member[] | null>(null);
  const [picked, setPicked] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/bots/${encodeURIComponent(botId)}/groups`;

  const search = async () => {
    setBusy(true);
    setPicked(null);
    try {
      setFound((await getJson<{ members: Member[] }>(`${base}/members?${new URLSearchParams({ community: community.id, q: query.trim() })}`, t('failed'))).members);
    } catch (e) {
      toast.error(reason(e, t('failed')));
    }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    const done = await sendJson(`${base}/data`, 'DELETE', { communityId: community.id, ...(what === 'member' && { userId: picked?.userId }) }, t('failed'));
    setBusy(false);
    if (!done) return;
    toast.success(t('done'));
    onDone();
  };

  return (
    <Overlay isOpen onClose={onClose} title={t('title', { name: community.name })}>
      <div className="space-y-5">
        <Segmented label={t('what')} value={what} options={(['member', 'all'] as const).map((x) => ({ value: x, label: t(x) }))} onChange={setWhat} />
        <p className="text-sm text-muted-foreground">{t(what === 'member' ? 'memberHint' : 'allHint')}</p>
        {what === 'member' ? (
          <>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim()) void search();
              }}
            >
              <Input className="min-w-0 flex-1" aria-label={t('search')} placeholder={t('search')} maxLength={100} value={query} onChange={(e) => setQuery(e.target.value)} />
              <Button type="submit" variant="outline" disabled={busy || !query.trim()}>
                <Search aria-hidden />
                {t('find')}
              </Button>
            </form>
            {found?.length === 0 ? <p className="text-sm text-muted-foreground">{t('nobody')}</p> : null}
            {found?.length ? (
              <ul className="max-h-60 space-y-1 overflow-y-auto" role="radiogroup" aria-label={t('search')}>
                {found.map((m) => (
                  <li key={m.userId}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                      <input type="radio" name="member" className="accent-[var(--color-brand)]" checked={picked?.userId === m.userId} onChange={() => setPicked(m)} />
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <span className="max-w-[40%] truncate text-xs text-muted-foreground">{m.userId}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="button" variant="destructive" disabled={busy || (what === 'member' && !picked)} onClick={() => void remove()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {what === 'member' && picked ? t('removeNamed', { name: picked.name }) : t('remove')}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
