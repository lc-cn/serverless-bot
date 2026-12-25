'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Megaphone, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Overlay } from '@/components/ui/overlay';
import { ShortTime } from '@/components/ui/short-time';
import { Textarea } from '@/components/ui/textarea';
import { canBroadcastToPeople } from '@/lib/bots/platform-abilities';
import { gapOf, MAX_BROADCAST_TEXT, withOptOut } from '@/lib/broadcast/rules';
import type { Broadcast as Sent, Peer } from '@/lib/broadcast/store';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { generateId } from '@/lib/shared/utils';
import { usePoll } from './use-poll';

const POLL_MS = 3_000;
/** 名单很长时只列这么多，其余的靠搜索 */
const LISTED = 50;

type Audience = { peers: Peer[]; optedOut: number };
const keyOf = (peer: Peer) => `${peer.type}:${peer.id}`;
const box = 'size-4 shrink-0 accent-primary';
const row = 'flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm';

function useCountText(platform: string) {
  const t = useTranslations('Broadcast');
  const groups = platform === 'discord' ? 'channels' : 'groups';
  return {
    groupsLabel: t(groups),
    countText: (peers: Pick<Peer, 'type'>[]) => {
      const people = peers.filter((x) => x.type === 'contact').length;
      const others = peers.length - people;
      const parts = [people ? t('countPeople', { count: people }) : '', others ? t(`count.${groups}`, { count: others }) : ''].filter(Boolean);
      return parts.length === 2 ? t('and', { a: parts[0], b: parts[1] }) : (parts[0] ?? '');
    },
  };
}

/** 整类选中，或打开名单一个个选 */
function ChooseAudience({
  audience,
  chosen,
  onChange,
  platform,
}: {
  audience: Audience;
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
  platform: string;
}) {
  const t = useTranslations('Broadcast');
  const { groupsLabel } = useCountText(platform);
  const [listing, setListing] = useState(false);
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const matches = audience.peers.filter((x) => !words || x.name.toLowerCase().includes(words));
  const kinds = (['contact', 'group'] as const)
    .map((type) => ({ type, peers: audience.peers.filter((x) => x.type === type) }))
    .filter((x) => x.peers.length > 0);

  const toggle = (peers: Peer[], on: boolean) => {
    const next = new Set(chosen);
    for (const peer of peers) {
      if (on) next.add(keyOf(peer));
      else next.delete(keyOf(peer));
    }
    onChange(next);
  };

  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">{t('to')}</legend>
      <div className="divide-y divide-border rounded-xl border border-border">
        {kinds.map(({ type, peers }) => {
          const count = peers.filter((x) => chosen.has(keyOf(x))).length;
          return (
            <label key={type} className={row}>
              <input
                type="checkbox"
                className={box}
                checked={count === peers.length}
                ref={(el) => {
                  if (el) el.indeterminate = count > 0 && count < peers.length;
                }}
                onChange={(e) => toggle(peers, e.target.checked)}
              />
              <span className="min-w-0 flex-1">{type === 'contact' ? t('people') : groupsLabel}</span>
              <span className="tabular-nums text-muted-foreground">{count > 0 && count < peers.length ? `${count} / ${peers.length}` : peers.length}</span>
            </label>
          );
        })}
      </div>
      {listing ? (
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} className="pl-9" aria-label={t('searchName')} placeholder={t('searchName')} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {matches.slice(0, LISTED).map((x) => (
              <label key={keyOf(x)} className={row}>
                <input type="checkbox" className={box} checked={chosen.has(keyOf(x))} onChange={(e) => toggle([x], e.target.checked)} />
                <span className="min-w-0 flex-1 truncate">{x.name}</span>
                {x.type === 'group' ? <span className="shrink-0 text-xs text-muted-foreground">{groupsLabel}</span> : null}
              </label>
            ))}
            {matches.length === 0 ? <p className="p-3 text-sm text-muted-foreground">{t('noMatch')}</p> : null}
            {matches.length > LISTED ? <p className="p-3 text-xs text-muted-foreground">{t('more', { count: matches.length - LISTED })}</p> : null}
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="py-1 text-sm font-medium text-brand underline underline-offset-4"
          onClick={() => {
            // 从空名单开始勾，不用先把其他人一个个去掉
            onChange(new Set());
            setListing(true);
          }}
        >
          {t('pick')}
        </button>
      )}
      {audience.optedOut > 0 ? <p className="text-xs text-muted-foreground">{t('optedOut', { count: audience.optedOut })}</p> : null}
    </fieldset>
  );
}

function Result({ item, busy, sending, onAct }: { item: Sent; busy: boolean; sending: boolean; onAct: (action: 'stop' | 'resume') => void }) {
  const t = useTranslations('Broadcast');
  const { sent, blocked, failed, unknown, skipped, todo } = item.counts;
  const handled = item.total - todo - item.counts.sending;
  const notes = [
    blocked ? t('blocked', { count: blocked }) : '',
    failed ? t('failed', { count: failed }) : '',
    unknown ? t('unknown', { count: unknown }) : '',
    skipped ? t('skipped', { count: skipped }) : '',
  ].filter(Boolean);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-sm">{item.text}</p>
        <ShortTime value={item.createdAt} className="shrink-0 text-xs tabular-nums text-muted-foreground" />
      </div>
      {item.status === 'sending' ? (
        <div
          role="progressbar"
          aria-label={t('sending')}
          aria-valuemin={0}
          aria-valuemax={item.total}
          aria-valuenow={handled}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${(handled / item.total) * 100}%` }} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-[13px] text-muted-foreground">
          {t(item.status === 'done' ? 'sentTo' : 'sentOf', { count: sent, total: item.total })}
          {notes.length ? ` · ${notes.join(' · ')}` : null}
        </p>
        {item.status === 'sending' ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onAct('stop')}>
            {t('stop')}
          </Button>
        ) : item.status === 'stopped' && todo > 0 && item.reason !== 'incomplete' ? (
          <Button type="button" variant="outline" size="sm" disabled={busy || sending} onClick={() => onAct('resume')}>
            {t('resume', { count: todo })}
          </Button>
        ) : null}
      </div>
      {item.status === 'stopped' && item.reason ? <p className="text-[13px] text-warning">{t(`stopped.${item.reason}`)}</p> : null}
      {item.missed.length ? (
        <details className="text-[13px] text-muted-foreground">
          <summary className="cursor-pointer py-1">{t('whoMissed')}</summary>
          <ul className="space-y-1 pt-1">
            {item.missed.map((x, i) => (
              <li key={i} className="break-words">
                {x.name}
                {t('colon')}
                {x.state === 'blocked' ? t('whyBlocked') : x.state === 'unknown' ? t('whyUnknown') : x.error}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** 群发：一个按钮，正在发时变成进度；写内容、选人、确认都在弹窗里 */
export function Broadcast({ botId, platform }: { botId: string; platform: string }) {
  const t = useTranslations('Broadcast');
  const { countText } = useCountText(platform);
  const url = `/api/bots/${encodeURIComponent(botId)}/broadcasts`;
  /** null：还没读到，或刚升级、还没执行数据库迁移 */
  const [recent, setRecent] = useState<Sent[] | null>(null);
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState<Audience | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  /** 正在确认的这一次。编号先定下，网络不好重复点也只发一次 */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = recent?.find((x) => x.status === 'sending');

  const load = useCallback(async () => {
    const data = await getJson<{ broadcasts: Sent[] }>(url, '').catch(() => null);
    if (data) setRecent(data.broadcasts);
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);
  const poll = useCallback(async () => {
    if (sending) await load();
  }, [sending, load]);
  usePoll(poll, POLL_MS);

  const loadAudience = async () => {
    setError('');
    try {
      const data = await getJson<Audience & { broadcasts: Sent[] }>(`${url}?audience=1`, t('loadFailed'));
      setRecent(data.broadcasts);
      setAudience({ peers: data.peers, optedOut: data.optedOut });
      const keys = new Set(data.peers.map(keyOf));
      // 群要自己选，免得把消息发到内部的群里
      setChosen((now) => (now.size ? new Set([...now].filter((x) => keys.has(x))) : new Set(data.peers.filter((x) => x.type === 'contact').map(keyOf))));
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    }
  };

  const show = () => {
    setConfirming(null);
    setOpen(true);
    void loadAudience();
  };

  const act = async (id: string, action: 'stop' | 'resume') => {
    setBusy(true);
    const data = await sendJson<{ broadcasts: Sent[] }>(`${url}/${id}`, 'PATCH', { action }, t('actFailed'));
    if (data) setRecent(data.broadcasts);
    setBusy(false);
  };

  const to = useMemo(() => audience?.peers.filter((x) => chosen.has(keyOf(x))) ?? [], [audience, chosen]);
  const send = async () => {
    setBusy(true);
    const body = { id: confirming, text, to: to.map(({ type, id }) => ({ type, id })) };
    const data = await sendJson<{ broadcasts: Sent[] }>(url, 'POST', body, t('sendFailed'));
    if (data) {
      setRecent(data.broadcasts);
      setConfirming(null);
      setText('');
      setChosen(new Set());
    }
    setBusy(false);
  };

  if (!recent) return null;
  const minutes = Math.ceil((to.length * (gapOf(platform) + 300)) / 60_000);
  const handled = sending ? sending.total - sending.counts.todo - sending.counts.sending : 0;
  const people = to.some((x) => x.type === 'contact');
  const past = recent.filter((x) => x !== sending);

  return (
    <>
      <Button type="button" variant="outline" className="h-10 shrink-0 max-md:h-12" onClick={show}>
        {sending ? <Loader2 className="animate-spin" aria-hidden /> : <Megaphone aria-hidden />}
        <span className="tabular-nums">{sending ? `${handled}/${sending.total}` : t('open')}</span>
        {sending ? <span className="sr-only">{t('sending')}</span> : null}
      </Button>
      <Overlay isOpen={open} onClose={() => setOpen(false)} title={t(confirming ? 'confirmTitle' : 'title')} className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
        {confirming ? (
          <div className="space-y-4">
            <p className="text-sm">{t('confirm', { who: countText(to) })}</p>
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-primary-line bg-primary-soft px-3 py-2 text-sm">
              {people ? withOptOut(text.trim()) : text.trim()}
            </p>
            {people && to.some((x) => x.type === 'group') ? <p className="text-xs text-muted-foreground">{t('lineOnlyPeople')}</p> : null}
            {minutes > 1 ? <p className="text-xs text-muted-foreground">{t('takes', { minutes })}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirming(null)}>
                {t('back')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void send()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t('sendNow')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {sending ? (
              <>
                <Result item={sending} busy={busy} sending onAct={(action) => void act(sending.id, action)} />
                <p className="text-xs text-muted-foreground">{t('canLeave')}</p>
              </>
            ) : error ? (
              <ErrorAlert error={error} onRetry={() => void loadAudience()} />
            ) : !audience ? (
              <LoadingBlock label={t('loading')} lines={3} />
            ) : audience.peers.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t(canBroadcastToPeople(platform) ? 'nobody' : 'noChannels')}</p>
            ) : (
              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setConfirming(generateId());
                }}
              >
                <div className="space-y-2">
                  <Label htmlFor="broadcast-text">{t('text')}</Label>
                  <Textarea
                    id="broadcast-text"
                    rows={4}
                    maxLength={MAX_BROADCAST_TEXT}
                    value={text}
                    placeholder={t('placeholder')}
                    onChange={(e) => setText(e.target.value)}
                  />
                  {text.length > MAX_BROADCAST_TEXT * 0.8 ? (
                    <p className="text-right text-xs tabular-nums text-muted-foreground">
                      {text.length} / {MAX_BROADCAST_TEXT}
                    </p>
                  ) : null}
                </div>
                <ChooseAudience audience={audience} chosen={chosen} onChange={setChosen} platform={platform} />
                <div className="flex justify-end">
                  <Button type="submit" disabled={!text.trim() || to.length === 0}>
                    {to.length ? t('next', { who: countText(to) }) : t('nextNobody')}
                  </Button>
                </div>
              </form>
            )}
            {past.length ? (
              <section className="space-y-3 border-t border-border pt-4">
                <h3 className="text-sm font-medium">{t('recent')}</h3>
                <ul className="space-y-4">
                  {past.map((x) => (
                    <li key={x.id}>
                      <Result item={x} busy={busy} sending={Boolean(sending)} onAct={(action) => void act(x.id, action)} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        )}
      </Overlay>
    </>
  );
}
