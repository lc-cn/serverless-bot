'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Check, Hand, Loader2, Search, SendHorizontal, Sparkles, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Segmented } from '@/components/ui/segmented';
import { ShortTime } from '@/components/ui/short-time';
import type { ChatThread } from '@/lib/chat/threads';
import { canBroadcast } from '@/lib/bots/platform-abilities';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { errorText } from '@/lib/http/api-wire-error';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { Broadcast } from './broadcast';
import { usePoll } from './use-poll';

/** 与 bot-settings 里的 PAUSE_FOREVER 一致 */
const PAUSE_FOREVER = 253402300799000;
const POLL_MS = 5_000;

type Peer = Pick<ChatThread, 'type' | 'id' | 'name'>;
type Message = { id: string; role: 'user' | 'bot' | 'system'; text: string; timestamp: number; from?: string; broadcast?: boolean };

const keyOf = (peer: Pick<Peer, 'type' | 'id'>) => `${peer.type}:${peer.id}`;

/** “今天”“昨天”，更早写日期 */
function useDay() {
  const locale = useLocale();
  const startOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  return (at: number) => {
    const days = Math.round((startOf(at) - startOf(Date.now())) / 86_400_000);
    return Math.abs(days) <= 1
      ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
      : new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' }).format(at);
  };
}

function PeerAvatar({ peer }: { peer: Peer }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground" aria-hidden>
      {peer.type === 'group' ? <Users className="size-4" /> : Array.from(peer.name.trim())[0]?.toUpperCase()}
    </span>
  );
}

function Conversation({
  platform,
  botId,
  peer,
  waiting,
  botPaused,
  canSend,
  find,
  onBack,
  onChanged,
}: {
  platform: string;
  botId: string;
  peer: Peer;
  waiting: ChatThread['waiting'];
  /** 整个机器人都暂停了自动回复 */
  botPaused: boolean;
  canSend: boolean;
  /** 正在查的字，打开时停在说到它的那句 */
  find: string;
  onBack: () => void;
  /** 发了消息或接手后，更新左边的列表 */
  onChanged: () => void;
}) {
  const t = useTranslations('ChatPanel');
  const locale = useLocale();
  const day = useDay();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [pausing, setPausing] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);

  // quiet：定时刷新，偶尔失败不提示
  const load = useCallback(
    async (quiet = false) => {
      try {
        const query = new URLSearchParams({ platform, bot_id: botId, peer_id: peer.id, peer_type: peer.type });
        const data = await getJson<{ messages: Message[]; pausedUntil: number | null }>(`/api/chat/messages?${query}`, t('loadFailed'));
        setPausedUntil(data.pausedUntil);
        // 接口返回新的在前，聊天里旧的在上面
        setMessages((data.messages ?? []).toReversed().sort((a, b) => a.timestamp - b.timestamp));
        setError('');
      } catch (e) {
        if (!quiet) setError(reason(e, t('loadFailed')));
      }
    },
    [platform, botId, peer.id, peer.type, t],
  );

  useEffect(() => {
    void load();
  }, [load]);
  usePoll(load, POLL_MS);

  const count = messages?.length ?? 0;
  const hit = find ? messages?.findLast((m) => m.text.toLowerCase().includes(find))?.id : undefined;
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const settle = () => {
      const found = hit ? box.querySelector(`[data-id="${CSS.escape(hit)}"]`) : null;
      if (found) found.scrollIntoView({ block: 'center' });
      else box.scrollTo({ top: box.scrollHeight });
    };
    // 手机上只看列表时对话是藏着的，藏着不能滚动，等显示出来再滚
    let hidden = true;
    const shown = new ResizeObserver(() => {
      const was = hidden;
      hidden = box.clientHeight === 0;
      if (was && !hidden) settle();
    });
    shown.observe(box);
    return () => shown.disconnect();
  }, [count, hit]);

  const setPaused = async (paused: boolean) => {
    setPausing(true);
    const body = { bot_id: botId, peer_id: peer.id, peer_type: peer.type, paused };
    const data = await sendJson<{ pausedUntil: number | null; unanswered: boolean }>('/api/chat/pause', 'PUT', body, t('pauseFailed'));
    if (data) {
      setPausedUntil(data.pausedUntil);
      if (data.unanswered) toast.warning(t('unanswered'), { description: t('unansweredHint', { name: peer.name }) });
      onChanged();
    }
    setPausing(false);
  };

  const markHandled = async () => {
    setPausing(true);
    const body = { bot_id: botId, peer_id: peer.id, peer_type: peer.type };
    if (await sendJson('/api/chat/handled', 'PUT', body, t('pauseFailed'))) {
      if (mine) toast.success(t('handledResumed'));
      setPausedUntil(null);
      onChanged();
    }
    setPausing(false);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setError('');
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform, bot_id: botId, text, peer_id: peer.id, peer_type: peer.type }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok) {
      setMessages((prev) => [...(prev ?? []), data.message]);
      setPausedUntil(data.pausedUntil);
      setText('');
      onChanged();
    } else {
      setError(errorText(data, t('sendFailed')));
    }
    setSending(false);
  };

  const mine = pausedUntil !== null;
  const clock = (at: number) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-14 items-center gap-3 border-b border-border px-4 py-2">
        <Button type="button" variant="ghost" size="icon" className="-ml-2 lg:hidden" aria-label={t('backToList')} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{peer.name}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {mine || botPaused ? <Hand className="size-3.5 shrink-0 text-warning" aria-hidden /> : <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden />}
            {botPaused
              ? t('botPaused')
              : !mine
                ? t('autoOn')
                : pausedUntil >= PAUSE_FOREVER
                  ? t('autoOff')
                  : t('autoOffUntil', { time: `${day(pausedUntil) === day(Date.now()) ? '' : `${day(pausedUntil)} `}${clock(pausedUntil)}` })}
          </p>
        </div>
        {/* 还在等回复时只留“不用回了”，它也会让机器人接着回 */}
        {canSend && !botPaused && !(mine && waiting) ? (
          <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={pausing} onClick={() => void setPaused(!mine)}>
            {t(mine ? 'resume' : 'takeOver')}
          </Button>
        ) : null}
      </div>
      {waiting && canSend ? (
        <div className="flex items-center justify-between gap-3 border-b border-border bg-warning-soft px-4 py-2 text-[13px] text-warning">
          <span>{t(waiting === 'human' && peer.type === 'group' ? 'waitingWhy.humanGroup' : `waitingWhy.${waiting}`)}</span>
          <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={pausing} onClick={() => void markHandled()}>
            <Check aria-hidden />
            {t(mine ? 'handledAndResume' : 'handled')}
          </Button>
        </div>
      ) : null}
      <div ref={list} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-muted p-4">
        {messages === null && !error ? <LoadingBlock label={t('loading')} lines={4} /> : null}
        {messages?.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t('noMessages')}</p> : null}
        {messages?.map((m, i) => {
          const before = messages[i - 1];
          const newDay = !before || day(before.timestamp) !== day(m.timestamp);
          const speaker = m.from && (newDay || before.from !== m.from || before.role === 'bot') ? m.from : null;
          const theirs = m.role !== 'bot';
          const owner = !theirs && m.id.split(':').at(-1)!.startsWith(OWNER_MESSAGE);
          return (
            <Fragment key={m.id}>
            {newDay ? <p className="py-1 text-center text-xs first-letter:uppercase text-muted-foreground">{day(m.timestamp)}</p> : null}
            <div data-id={m.id} className={cn('flex max-w-[85%] flex-col gap-1 sm:max-w-[70%]', !theirs && 'ml-auto items-end')}>
              {speaker ? <p className="text-xs font-medium text-muted-foreground">{speaker}</p> : null}
              <p
                className={cn(
                  'w-fit whitespace-pre-wrap break-words rounded-xl border px-3 py-2 text-sm',
                  theirs ? 'border-border bg-card' : owner ? 'border-transparent bg-primary text-primary-foreground' : 'border-primary-line bg-primary-soft',
                  m.id === hit && 'ring-2 ring-warning',
                )}
              >
                {m.text}
              </p>
              <p className="text-[11px] tabular-nums text-muted-foreground">
                {theirs ? null : `${t(m.broadcast ? 'byBroadcast' : owner ? 'byOwner' : 'byBot')} · `}
                {clock(m.timestamp)}
              </p>
            </div>
            </Fragment>
          );
        })}
      </div>
      <div className="space-y-2 border-t border-border p-3">
        {error ? <ErrorAlert error={error} /> : null}
        {canSend ? (
          <>
            <form onSubmit={send} className="flex gap-2">
              <Input
                value={text}
                aria-label={t('inputPlaceholder', { name: peer.name })}
                placeholder={t('inputPlaceholder', { name: peer.name })}
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" className="h-10 max-md:h-12" disabled={sending || !text.trim()}>
                {sending ? <Loader2 className="animate-spin" aria-hidden /> : <SendHorizontal aria-hidden />}
                {t('send')}
              </Button>
            </form>
            {!mine && !botPaused && peer.type === 'contact' ? <p className="text-xs text-muted-foreground">{t('pauseHint')}</p> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** 会话：左边是谁说了什么、谁在等，右边看完整对话，也可以自己回 */
export function ChatPanel({
  platform,
  botId,
  botPaused,
  canSend,
  selected,
  onSelect,
  onThreads,
}: {
  platform: string;
  botId: string;
  botPaused: boolean;
  canSend: boolean;
  /** 打开的会话，写成 contact:编号 */
  selected: string | null;
  onSelect: (key: string | null) => void;
  /** 列表更新了，标签上的数字跟着变 */
  onThreads: (threads: ChatThread[]) => void;
}) {
  const t = useTranslations('ChatPanel');
  const [threads, setThreads] = useState<ChatThread[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  /** 电脑上没有选会话时打开在等的人，没有就打开最近的，之后来了新消息也不换走 */
  const [first, setFirst] = useState<string | null>(null);
  const [show, setShow] = useState<'all' | 'waiting'>('all');
  /** 按内容查到的，words 是查的字 */
  const [found, setFound] = useState<{ words: string; threads: ChatThread[] } | null>(null);
  const told = useRef(onThreads);
  told.current = onThreads;

  const load = useCallback(
    async (quiet = false) => {
      try {
        const data = await getJson<{ threads: ChatThread[] }>(`/api/chat/threads?bot_id=${encodeURIComponent(botId)}`, t('loadFailed'));
        setThreads(data.threads);
        told.current(data.threads);
        const top = data.threads.find((x) => x.waiting) ?? data.threads[0];
        setFirst((now) => now ?? (top ? keyOf(top) : null));
        setError('');
      } catch (e) {
        if (!quiet) setError(reason(e, t('loadFailed')));
      }
    },
    [botId, t],
  );
  useEffect(() => {
    void load();
  }, [load]);
  usePoll(load, POLL_MS);

  // 从记录点进来的会话可能已经不在列表里，用编号当名字
  const opened = selected ?? first;
  const waiting = threads?.filter((x) => x.waiting).length ?? 0;
  const words = search.trim().toLowerCase();
  useEffect(() => {
    if (!words) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ bot_id: botId, q: words });
      const data = await getJson<{ threads: ChatThread[] }>(`/api/chat/threads?${query}`, '').catch(() => null);
      if (!stale) setFound({ words, threads: data?.threads ?? [] });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [words, botId]);
  const list = (words ? (found?.words === words ? found.threads : null) : threads)?.filter((x) => show === 'all' || x.waiting);
  const thread = threads?.find((x) => keyOf(x) === opened);
  const peer = useMemo((): Peer | null => {
    if (!opened) return null;
    if (thread) return thread;
    const at = opened.indexOf(':');
    const type = opened.slice(0, at);
    return type === 'group' || type === 'contact' ? { type, id: opened.slice(at + 1), name: opened.slice(at + 1) } : null;
  }, [opened, thread]);

  if (error && !threads) return <ErrorAlert error={error} onRetry={() => void load()} />;
  if (threads?.length === 0 && !peer) {
    return (
      <Card className="p-5">
        <EmptyState illustration="messages" title={t('emptyTitle')} description={t('empty')} />
      </Card>
    );
  }

  return (
    <Card className={cn('grid gap-0 overflow-hidden p-0 grid-cols-[minmax(0,1fr)] lg:grid-cols-[20rem_minmax(0,1fr)] lg:h-[max(28rem,calc(100dvh-15.5rem))]', selected ? 'h-[calc(100dvh-6rem)]' : 'h-[max(28rem,calc(100dvh-14.5rem))]')}>
      <div className={cn('flex min-h-0 flex-col border-border lg:flex lg:border-r', selected && 'max-lg:hidden')}>
        <div className="space-y-2 border-b border-border p-3">
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={search} className="pl-9" aria-label={t('search')} placeholder={t('search')} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {canSend && canBroadcast(platform) ? <Broadcast botId={botId} platform={platform} /> : null}
          </div>
          <Segmented
            label={t('show')}
            value={show}
            onChange={setShow}
            options={[
              { value: 'all', label: t('all') },
              { value: 'waiting', label: t('waitingCount', { count: waiting }) },
            ]}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {list ? null : <LoadingBlock label={t('loading')} lines={5} />}
          {list?.length === 0 ? <p className="p-4 text-center text-sm text-muted-foreground">{t(words ? 'noMatch' : 'nobodyWaiting')}</p> : null}
          <ul className="space-y-0.5">
            {list?.map((x) => {
              const key = keyOf(x);
              const active = key === opened;
              return (
                <li key={key}>
                  <button
                    type="button"
                    aria-current={active || undefined}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-xl border border-transparent px-2.5 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring',
                      selected && active ? 'border-primary-line bg-primary-soft' : 'hover:bg-muted',
                      !selected && active && 'lg:border-primary-line lg:bg-primary-soft',
                    )}
                    onClick={() => onSelect(key)}
                  >
                    <PeerAvatar peer={x} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-medium">{x.name}</span>
                        <ShortTime value={x.last.at} className="shrink-0 text-[11px] tabular-nums text-muted-foreground" />
                      </span>
                      <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {x.found ?? (x.last.from === 'them' ? x.last.text : x.waiting && x.asked ? x.asked : t(x.last.from === 'owner' ? 'mineSaid' : 'botSaid', { text: x.last.text }))}
                        </span>
                        {x.waiting ? (
                          <span className="shrink-0 rounded-full bg-warning-soft px-2 text-[11px] font-medium leading-5 text-warning">{t(`waitingFor.${x.waiting}`)}</span>
                        ) : x.pausedUntil ? (
                          <Hand className="size-3.5 shrink-0 text-warning" aria-label={t('autoOff')} />
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <div className={cn('min-h-0 min-w-0', !selected && 'max-lg:hidden')}>
        {peer ? (
          <Conversation
            key={keyOf(peer)}
            platform={platform}
            botId={botId}
            peer={peer}
            waiting={thread?.waiting ?? null}
            botPaused={botPaused}
            canSend={canSend}
            find={found?.words === words ? words : ''}
            onBack={() => onSelect(null)}
            onChanged={() => void load(true)}
          />
        ) : null}
      </div>
    </Card>
  );
}
