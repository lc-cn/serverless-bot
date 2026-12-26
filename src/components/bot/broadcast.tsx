'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Megaphone, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { ShortTime } from '@/components/ui/short-time';
import { Textarea } from '@/components/ui/textarea';
import { canBroadcastToPeople } from '@/lib/bots/platform-abilities';
import { gapOf, MAX_BROADCAST_TEXT, MAX_DAYS_AHEAD, withOptOut } from '@/lib/broadcast/rules';
import type { Broadcast as Sent, Peer, Target } from '@/lib/broadcast/store';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { generateId } from '@/lib/shared/utils';
import { morning, toLocal } from './local-time';
import { usePoll } from './use-poll';

const POLL_MS = 3_000;
/** 名单很长时只列这么多，其余的靠搜索 */
const LISTED = 50;
/** 确认按钮出现后先等一下才能点，免得连点两下“下一步”就发出去了 */
const ARM_MS = 700;
/** 确认时最多写出这么多个名字 */
const NAMED = 5;

type Audience = { peers: Peer[]; optedOut: number };
/** 按哪些标签选的，和选标签以前选了谁 */
type ByTag = { tags: string[]; before: Set<string> } | null;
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
  byTag,
  setByTag,
  onChange,
  platform,
}: {
  audience: Audience;
  chosen: Set<string>;
  byTag: ByTag;
  setByTag: (byTag: ByTag) => void;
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

  /** 有哪些标签、各有几个人，人多的在前 */
  const counts = new Map<string, number>();
  for (const tag of audience.peers.flatMap((x) => x.tags ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const tags = [...counts].sort(([, a], [, b]) => b - a);
  /** 只发给有这些标签的人；都不选就回到选标签以前。选好的群不变 */
  const picked = byTag?.tags ?? [];
  const pickTag = (tag: string) => {
    const now = picked.includes(tag) ? picked.filter((x) => x !== tag) : [...picked, tag];
    const before = byTag?.before ?? chosen;
    setByTag(now.length ? { tags: now, before } : null);
    const people = audience.peers.filter((x) => x.type === 'contact' && (now.length ? x.tags?.some((y) => now.includes(y)) : before.has(keyOf(x))));
    onChange(new Set([...people.map(keyOf), ...audience.peers.filter((x) => x.type === 'group' && chosen.has(keyOf(x))).map(keyOf)]));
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
                onChange={(e) => {
                  if (type === 'contact') setByTag(null);
                  toggle(peers, e.target.checked);
                }}
              />
              <span className="min-w-0 flex-1">{type === 'contact' ? t('people') : groupsLabel}</span>
              <span className="tabular-nums text-muted-foreground">{count > 0 && count < peers.length ? `${count} / ${peers.length}` : peers.length}</span>
            </label>
          );
        })}
      </div>
      {tags.length ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">{t('byTag')}</p>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
            {tags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                aria-pressed={picked.includes(tag)}
                className={cn(
                  'flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-[13px] focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10',
                  picked.includes(tag) ? 'border-primary-line bg-primary-soft text-brand' : 'border-border bg-card hover:border-primary',
                )}
                onClick={() => pickTag(tag)}
              >
                <span className="truncate">{tag}</span>
                <span className="tabular-nums text-muted-foreground">{count}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {listing ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={search} className="pl-9" aria-label={t('searchName')} placeholder={t('searchName')} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Button type="button" variant="ghost" className="h-10 shrink-0 max-md:h-12" disabled={chosen.size === 0} onClick={() => {
              setByTag(null);
              onChange(new Set());
            }}>
              {t('clear')}
            </Button>
          </div>
          <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {matches.slice(0, LISTED).map((x) => (
              <label key={keyOf(x)} className={row}>
                <input type="checkbox" className={box} checked={chosen.has(keyOf(x))} onChange={(e) => {
                  // 手动改过名单，就不再是按标签选的
                  setByTag(null);
                  toggle([x], e.target.checked);
                }} />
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
          onClick={() => setListing(true)}
        >
          {t('pick')}
        </button>
      )}
      {audience.optedOut > 0 ? <p className="text-xs text-muted-foreground">{t('optedOut', { count: audience.optedOut })}</p> : null}
    </fieldset>
  );
}

/** 谁没收到、谁收到了、谁还没发，点开才去取 */
function Recipients({ url, item }: { url: string; item: Sent }) {
  const t = useTranslations('Broadcast');
  const [shown, setShown] = useState(false);
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [error, setError] = useState('');
  const { sent, todo } = item.counts;
  useEffect(() => {
    if (!shown) return;
    let stale = false;
    getJson<{ targets: Target[] }>(`${url}/${item.id}`, t('loadFailed'))
      .then((data) => {
        if (!stale) setTargets(data.targets);
      })
      .catch((e) => {
        if (!stale) setError(reason(e, t('loadFailed')));
      });
    return () => {
      stale = true;
    };
    // 数字变了就重新取
  }, [shown, url, item.id, sent, todo, item.status, t]);

  const got = targets?.filter((x) => x.state === 'sent' || x.state === 'sending') ?? [];
  const left = targets?.filter((x) => x.state === 'todo') ?? [];
  const missed = targets?.filter((x) => !got.includes(x) && !left.includes(x)) ?? [];
  const why = (x: Target) =>
    x.state === 'blocked' ? t(`whyBlocked.${x.type}`) : x.state === 'unknown' ? t('whyUnknown') : x.state === 'skipped' ? t('whySkipped') : x.error;
  const names = (list: Target[]) => list.map((x) => x.name).join(t('separator'));
  const { blocked, failed, unknown, skipped } = item.counts;
  return (
    <details className="text-[13px] text-muted-foreground" onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary className="cursor-pointer py-1">{t('recipients')}</summary>
      <div className="max-h-56 space-y-2 overflow-y-auto break-words rounded-xl bg-muted p-3">
        {error ? <p>{error}</p> : !targets ? <p>{t('loading')}</p> : null}
        {missed.length ? (
          <div>
            <p className="font-medium text-foreground">{t('missed', { count: blocked + failed + unknown + skipped })}</p>
            <ul>
              {missed.map((x, i) => (
                <li key={i}>
                  {x.name}
                  {t('colon')}
                  {why(x)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {got.length ? (
          <div>
            <p className="font-medium text-foreground">{t('got', { count: sent + item.counts.sending })}</p>
            <p>{names(got)}</p>
          </div>
        ) : null}
        {left.length ? (
          <div>
            <p className="font-medium text-foreground">{t('left', { count: todo })}</p>
            <p>{names(left)}</p>
          </div>
        ) : null}
        {targets && targets.length < item.total ? <p>{t('listCut', { count: targets.length })}</p> : null}
      </div>
    </details>
  );
}

function Result({ url, item, busy, sending, onAct }: { url: string; item: Sent; busy: boolean; sending: boolean; onAct: (action: 'stop' | 'resume') => void }) {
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
        <ShortTime value={item.startsAt} className="shrink-0 text-xs tabular-nums text-muted-foreground" />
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
      <Recipients url={url} item={item} />
    </div>
  );
}

/** 群发：一个按钮，正在发时变成进度；写内容、选人、确认都在弹窗里 */
export function Broadcast({ botId, platform }: { botId: string; platform: string }) {
  const t = useTranslations('Broadcast');
  const { countText } = useCountText(platform);
  const url = `/api/bots/${encodeURIComponent(botId)}/broadcasts`;
  /** null：还没读到，或刚升级、还没执行数据库迁移 */
  const locale = useLocale();
  /** 按浏览器的时区，和时间框一致 */
  const timeText = (time: number) => new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(time);
  const [recent, setRecent] = useState<Sent[] | null>(null);
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState<Audience | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [byTag, setByTag] = useState<ByTag>(null);
  /** 正在确认：发新的，或接着发上次剩下的 */
  const [confirming, setConfirming] = useState<'new' | Sent | null>(null);
  const [armed, setArmed] = useState(false);
  /** 内容和收件人不变，编号就不变：没收到回应再点一次，也只会发一遍 */
  const attempt = useRef({ key: '', id: '' });
  const [busy, setBusy] = useState(false);
  /** 约好的时间；null 表示现在就发 */
  const [at, setAt] = useState<string | null>(null);
  const sending = recent?.find((x) => x.status === 'sending');

  const load = useCallback(async () => {
    const data = await getJson<{ broadcasts: Sent[] }>(url, '').catch(() => null);
    if (data) setRecent(data.broadcasts);
    return data?.broadcasts;
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);
  // 点停止时正在发的那一条还没有结果，等它
  const unsettled = recent?.some((x) => x.status === 'sending' || x.counts.sending > 0) ?? false;
  const poll = useCallback(async () => {
    // 约好的快到时间了，看它开始没有
    if (unsettled || recent?.some((x) => x.status === 'planned' && x.startsAt <= Date.now())) await load();
  }, [unsettled, recent, load]);
  usePoll(poll, POLL_MS);
  useEffect(() => {
    setArmed(false);
    if (!confirming) return;
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const resetForm = (peers: Peer[]) => {
    setConfirming(null);
    setText('');
    setAt(null);
    setByTag(null);
    setChosen(new Set(peers.filter((x) => x.type === 'contact').map(keyOf)));
    attempt.current = { key: '', id: '' };
  };
  /** 上次没收到回应的那一次，其实已经发出去了 */
  const wasSent = (list?: Sent[]) => Boolean(attempt.current.id && list?.some((x) => x.id === attempt.current.id));

  const loadAudience = async () => {
    setError('');
    try {
      const data = await getJson<Audience & { broadcasts: Sent[] }>(`${url}?audience=1`, t('loadFailed'));
      setRecent(data.broadcasts);
      setAudience({ peers: data.peers, optedOut: data.optedOut });
      if (wasSent(data.broadcasts)) return resetForm(data.peers);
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
    if (data) {
      setRecent(data.broadcasts);
      setConfirming(null);
    }
    setBusy(false);
  };

  const to = useMemo(() => audience?.peers.filter((x) => chosen.has(keyOf(x))) ?? [], [audience, chosen]);
  const sendAt = at === null ? undefined : new Date(at).getTime();
  const send = async () => {
    setBusy(true);
    const targets = to.map(({ type, id }) => ({ type, id }));
    const key = JSON.stringify([text.trim(), targets.map((x) => `${x.type}:${x.id}`).sort(), sendAt]);
    if (attempt.current.key !== key) {
      // 改了内容或收件人就算新的一次，先确认上一次有没有发出去
      if (attempt.current.id) {
        const list = await load();
        if (!list) toast.error(t('sendFailed'));
        else if (wasSent(list)) resetForm(audience?.peers ?? []);
        if (!list || !attempt.current.id) return setBusy(false);
      }
      attempt.current = { key, id: generateId() };
    }
    const body = { id: attempt.current.id, text, to: targets, send_at: sendAt };
    const data = await sendJson<{ broadcasts: Sent[] }>(url, 'POST', body, t('sendFailed'));
    // 没收到回应时可能已经在发了，看一下再决定要不要留着内容
    const now = data?.broadcasts ?? (await load());
    if (data) setRecent(data.broadcasts);
    if (wasSent(now)) {
      if (sendAt) toast.success(t('planned'));
      resetForm(audience?.peers ?? []);
    }
    setBusy(false);
  };

  if (!recent) return null;
  const count = confirming && confirming !== 'new' ? confirming.counts.todo : to.length;
  const minutes = Math.ceil((count * (gapOf(platform) + 300)) / 60_000);
  const handled = sending ? sending.total - sending.counts.todo - sending.counts.sending : 0;
  const people = to.some((x) => x.type === 'contact');
  // 群一定写出名字，免得发错地方；人多时不写
  const named = [...to.filter((x) => x.type === 'group'), ...(to.length <= NAMED ? to.filter((x) => x.type === 'contact') : [])].map((x) => x.name);
  const names = named.slice(0, NAMED).join(t('separator'));
  const planned = recent.filter((x) => x.status === 'planned');
  const past = recent.filter((x) => x !== sending && x.status !== 'planned');

  return (
    <>
      <Button type="button" variant="outline" className="h-10 shrink-0 max-md:h-12" onClick={show}>
        {sending ? <Loader2 className="animate-spin" aria-hidden /> : <Megaphone aria-hidden />}
        <span className="tabular-nums">{sending ? `${handled}/${sending.total}` : t('open')}</span>
        {sending ? <span className="sr-only">{t('sending')}</span> : null}
      </Button>
      <Overlay isOpen={open} onClose={() => setOpen(false)} title={t(confirming === null ? 'title' : confirming === 'new' ? 'confirmTitle' : 'resumeTitle')} className="max-w-lg">
        {confirming ? (
          <div className="space-y-4">
            <div className="space-y-1 text-sm">
              <p>{confirming !== 'new' ? t('confirmResume', { count }) : sendAt ? t('confirmPlan', { who: countText(to), time: timeText(sendAt) }) : t('confirm', { who: countText(to) })}</p>
              {confirming === 'new' && names ? (
                <p className="break-words text-muted-foreground">{t('names', { names: named.length > NAMED ? t('andMore', { names }) : names })}</p>
              ) : null}
            </div>
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-primary-line bg-primary-soft px-3 py-2 text-sm">
              {confirming !== 'new' ? confirming.text : people ? withOptOut(text.trim()) : text.trim()}
            </p>
            {confirming === 'new' && people && to.some((x) => x.type === 'group') ? <p className="text-xs text-muted-foreground">{t('lineOnlyPeople')}</p> : null}
            {minutes > 1 ? <p className="text-xs text-muted-foreground">{t('takes', { minutes })}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirming(null)}>
                {t(confirming === 'new' ? 'back' : 'cancel')}
              </Button>
              <Button type="button" disabled={busy || !armed} onClick={() => void (confirming === 'new' ? send() : act(confirming.id, 'resume'))}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t(confirming === 'new' && sendAt ? 'plan' : 'sendNow')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {sending ? (
              <>
                <Result url={url} item={sending} busy={busy} sending onAct={(action) => void act(sending.id, action)} />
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
                  if (sendAt !== undefined && !(sendAt > Date.now())) return void toast.error(t('past'));
                  setConfirming('new');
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
                    <p className="flex justify-between gap-3 text-xs text-muted-foreground">
                      <span className="text-warning">{text.length >= MAX_BROADCAST_TEXT ? t('tooLong') : null}</span>
                      <span className="tabular-nums">
                        {text.length} / {MAX_BROADCAST_TEXT}
                      </span>
                    </p>
                  ) : null}
                </div>
                {platform === 'discord' ? <p className="text-xs text-muted-foreground">{t('whyChannels')}</p> : null}
                <ChooseAudience audience={audience} chosen={chosen} byTag={byTag} setByTag={setByTag} onChange={setChosen} platform={platform} />
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium">{t('when')}</legend>
                  <Segmented
                    label={t('when')}
                    value={at === null ? 'now' : 'later'}
                    onChange={(x) => setAt(x === 'now' ? null : morning(1))}
                    options={(['now', 'later'] as const).map((x) => ({ value: x, label: t(`whenIs.${x}`) }))}
                  />
                  {at !== null ? (
                    <Input type="datetime-local" required aria-label={t('time')} min={toLocal(new Date())} max={toLocal(new Date(Date.now() + MAX_DAYS_AHEAD * 86_400_000))} value={at} onChange={(e) => setAt(e.target.value)} />
                  ) : null}
                </fieldset>
                <div className="flex justify-end">
                  <Button type="submit" disabled={!text.trim() || to.length === 0}>
                    {to.length ? t('next', { who: countText(to) }) : t('nextNobody')}
                  </Button>
                </div>
              </form>
            )}
            {planned.length ? (
              <section className="space-y-3 border-t border-border pt-4">
                <h3 className="text-sm font-medium">{t('plannedTitle')}</h3>
                <ul className="space-y-4">
                  {planned.map((x) => (
                    <li key={x.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-3">
                        <p className="min-w-0 text-[13px] text-muted-foreground">{t('plannedFor', { time: timeText(x.startsAt), count: x.total })}</p>
                        <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={() => void act(x.id, 'stop')}>
                          {t('cancelPlan')}
                        </Button>
                      </div>
                      <p className="line-clamp-2 break-words text-sm">{x.text}</p>
                      <Recipients url={url} item={x} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {past.length ? (
              <section className="space-y-3 border-t border-border pt-4">
                <h3 className="text-sm font-medium">{t('recent')}</h3>
                <ul className="space-y-4">
                  {past.map((x) => (
                    <li key={x.id}>
                      <Result url={url} item={x} busy={busy} sending={Boolean(sending)} onAct={() => setConfirming(x)} />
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
