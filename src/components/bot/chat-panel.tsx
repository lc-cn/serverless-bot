'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, Check, Copy, Hand, Search, Sparkles, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ShortTime } from '@/components/ui/short-time';
import { tailOf } from '@/lib/chat/peer-tail';
import type { ChatThread } from '@/lib/chat/threads';
import { canBroadcast } from '@/lib/bots/platform-abilities';
import { extrasOf } from '@/lib/bots/reply-extras';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { errorText } from '@/lib/http/api-wire-error';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { findContact } from '@/lib/customers/text';
import { cn } from '@/lib/shared/utils';
import type { Message as Content } from '@/types';
import { Broadcast } from './broadcast';
import { Composer, unsentText } from './composer';
import { CustomerPanel } from './customer-panel';
import { canPush } from '@/lib/bots/platform-abilities';
import { PeerAvatar } from './peer-avatar';
import { lessonOf, TeachDialog, type Lesson } from './teach';
import { useCustomer, usePhrases, type Phrases } from './use-customer';
import { useLivePoll } from './use-live-poll';

/** 与 bot-settings 里的 PAUSE_FOREVER 一致 */
const PAUSE_FOREVER = 253402300799000;
/** 没连上推送时隔这么久取一次 */
const POLL_MS = 5_000;
/** 列表要查的多，消息很密时隔这么久才更新一次 */
const LIST_GAP_MS = 1_000;

type Peer = Pick<ChatThread, 'type' | 'id' | 'name' | 'unnamed' | 'nick' | 'avatar'>;
type Message = { id: string; role: 'user' | 'bot' | 'system'; text: string; timestamp: number; from?: string; broadcast?: boolean; delivery?: 'waiting' | 'sent' | 'lost'; content?: Content };

type Team = { people: { id: string; name: string }[]; me: string };
const NO_TEAM: Team = { people: [], me: '' };
const nameIn = (team: Team, id: string) => team.people.find((x) => x.id === id)?.name ?? '';
/** 下拉框里不能用空值 */
const NOBODY = '*';

const keyOf = (peer: Pick<Peer, 'type' | 'id'>) => `${peer.type}:${peer.id}`;

/** 着急的最前，等着处理的其次，等得久的先回；其余按时间 */
const rank = (x: ChatThread) => (x.waiting === 'upset' ? 0 : x.waiting ? 1 : 2);
const inOrder = (a: ChatThread, b: ChatThread) => rank(a) - rank(b) || (a.waitingSince && b.waitingSince ? a.waitingSince - b.waitingSince : 0);
/** 刚打开的一会儿里不算点了“不用回了”：连点“去回复”时，第二下正好落在那里 */
const JUST_OPENED_MS = 700;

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

function Conversation({
  platform,
  botId,
  peer,
  thread,
  team,
  next,
  phrases,
  botPaused,
  noReplies = false,
  canSend,
  find,
  byHand,
  aside,
  onBack,
  onOpen,
  onChanged,
}: {
  platform: string;
  botId: string;
  peer: Peer;
  thread: ChatThread | undefined;
  team: Team;
  /** 除了这个人，下一个该回的 */
  next: ChatThread | undefined;
  phrases: Phrases;
  /** 整个机器人都暂停了自动回复 */
  botPaused: boolean;
  /** 还没设置怎么回答，谁来都不会回 */
  noReplies?: boolean;
  canSend: boolean;
  /** 正在查的字，打开时停在说到它的那句 */
  find: string;
  /** 自己点开的，直接能打字 */
  byHand: boolean;
  /** 机器人现在会怎么答 */
  aside?: React.ReactNode;
  onBack: () => void;
  onOpen: (key: string) => void;
  /** 发了消息或接手后，更新左边的列表 */
  onChanged: () => void;
}) {
  const t = useTranslations('ChatPanel');
  const locale = useLocale();
  const day = useDay();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState('');
  /** 刚处理完，提示下一个该回谁 */
  const [done, setDone] = useState(false);
  const [side, setSide] = useState<'customer' | 'bot'>('customer');
  const [sheet, setSheet] = useState(false);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  /** 要放进输入框的话 */
  const [offer, setOffer] = useState<{ text: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const openedAt = useRef(0);
  /** 刚点完“不用回了”，“去回复”就出现在同一个地方，连点时不算 */
  const handledAt = useRef(0);
  useEffect(() => {
    openedAt.current = Date.now();
  }, []);
  const waiting = thread?.waiting ?? null;
  const theirs = messages?.filter((m) => m.role === 'user') ?? [];
  const customer = useCustomer(botId, peer.type === 'contact' ? peer.id : null, theirs.at(-1)?.timestamp ?? 0, onChanged);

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
  useLivePoll(botId, load, { ms: POLL_MS, chat: `${peer.type}:${peer.id}` });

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
    // 手机上只看列表时对话是藏着的，藏着不能滚动，等显示出来再滚；
    // 弹出键盘、转屏让高度变了时，原来停在最后就还停在最后
    let height = 0;
    let atEnd = true;
    const moved = () => {
      atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    };
    box.addEventListener('scroll', moved, { passive: true });
    const shown = new ResizeObserver(() => {
      const was = height;
      height = box.clientHeight;
      if (was === 0 && height > 0) settle();
      else if (atEnd) box.scrollTo({ top: box.scrollHeight });
    });
    shown.observe(box);
    return () => {
      shown.disconnect();
      box.removeEventListener('scroll', moved);
    };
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

  const assign = async (userId: string) => {
    if (await sendJson('/api/chat/assign', 'PUT', { bot_id: botId, peer_id: peer.id, peer_type: peer.type, user_id: userId === NOBODY ? null : userId }, t('assignFailed'))) onChanged();
  };

  const markHandled = async () => {
    if (Date.now() - openedAt.current < JUST_OPENED_MS) return;
    const before = { reason: waiting ?? 'new', paused_until: pausedUntil, since: thread?.waitingSince ?? null, assignee: thread?.assignee ?? null };
    setPausing(true);
    const body = { bot_id: botId, peer_id: peer.id, peer_type: peer.type };
    if (await sendJson('/api/chat/handled', 'PUT', body, t('pauseFailed'))) {
      const undo = async () => {
        if (!(await sendJson('/api/chat/handled', 'PUT', { ...body, undo: before }, t('pauseFailed')))) return;
        setPausedUntil(before.paused_until);
        onChanged();
      };
      toast.success(t(mine ? 'handledResumed' : 'handledDone', { name: peer.name }), { duration: 10_000, action: { label: t('undo'), onClick: () => void undo() } });
      setPausedUntil(null);
      handledAt.current = Date.now();
      setDone(true);
      onChanged();
    }
    setPausing(false);
  };

  const send = async (text: string) => {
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
      setDone(waiting !== null);
      onChanged();
      return true;
    } else {
      setError(errorText(data, t('sendFailed')));
      return false;
    }
  };

  const mine = pausedUntil !== null;
  // 是哪句话让对方看起来着急了
  const mood = thread?.mood;
  const upsetBy = mood && theirs.findLast((m) => m.timestamp <= mood.at)?.id;
  const profile = customer.info?.profile;
  const found = profile ? findContact(theirs.map((m) => m.text), { values: profile.fields.map((f) => f.value), ignored: profile.ignored }) : null;
  const callName = peer.type === 'contact' ? profile?.fields.find((f) => f.key === 'callName')?.value || peer.nick : '';
  const panel = <CustomerPanel peer={peer} customer={customer} found={found} canEdit={canSend} canAskAi={phrases.canAskAi} canPush={canPush(platform)} />;
  const keeps = phrases.canPush === 'no' || messages?.some((m) => m.delivery);
  const clock = (at: number) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return (
    <div className="flex h-full min-h-0">
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="shrink-0 flat:flex flat:items-center flat:border-b flat:border-border flat:pr-3">
      <div className="flex min-h-14 min-w-0 items-center gap-3 border-b border-border px-4 py-2 max-pad:gap-2 max-pad:px-3 flat:min-h-11 flat:flex-1 flat:border-b-0 flat:py-0.5">
        <Button type="button" variant="ghost" size="icon" className="-ml-2 -mr-1 pad:hidden" aria-label={t('backToList')} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <PeerAvatar peer={peer} className="size-9 max-pad:hidden flat:flex flat:size-7" />
        <div className="min-w-0 flex-1 flat:flex flat:items-center flat:gap-3">
          <p className="flex min-w-0 items-center gap-0.5">
            <span className="truncate text-sm font-semibold">{peer.name}</span>
            {peer.type === 'group' ? <Button
              type="button"
              variant="ghost"
              size="icon"
              className="-my-2 size-8 shrink-0 text-muted-foreground max-pad:-mr-2"
              title={t('copyGroupId', { id: peer.id })}
              aria-label={t('copyGroupId', { id: peer.id })}
              onClick={() =>
                void navigator.clipboard.writeText(peer.id).then(
                  () => toast.success(t('idCopied'), { description: peer.id }),
                  () => toast.info(peer.id),
                )
              }
            >
              <Copy className="size-3.5" aria-hidden />
            </Button> : null}
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground flat:shrink-0">
            {mine || botPaused ? <Hand className="size-3.5 shrink-0 text-warning" aria-hidden /> : <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden />}
            <span className="truncate">{botPaused
              ? t('botPaused')
              : !mine
                ? t(noReplies ? 'autoNone' : 'autoOn')
                : pausedUntil >= PAUSE_FOREVER
                  ? t('autoOff')
                  : t('autoOffUntil', { time: `${day(pausedUntil) === day(Date.now()) ? '' : `${day(pausedUntil)} `}${clock(pausedUntil)}` })}</span>
          </p>
        </div>
        {team.people.length > 0 && canSend && thread ? (
          <Select value={thread.assignee ?? NOBODY} onValueChange={(id) => void assign(id)}>
            <SelectTrigger className="h-8 w-auto max-w-32 shrink-0 text-[13px]" aria-label={t('assignee')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>{t('unassigned')}</SelectItem>
              {team.people.map((x) => (
                <SelectItem key={x.id} value={x.id}>
                  {x.id === team.me ? t('assignedMe') : x.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {/* 还在等回复时只留“不用回了”，它也会让机器人接着回 */}
        {canSend && !botPaused && !(mine && waiting) ? (
          <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={t(mine ? 'resume' : 'takeOver')} disabled={pausing} onClick={() => void setPaused(!mine)}>
            <span className="max-pad:hidden">{t(mine ? 'resume' : 'takeOver')}</span>
            <span className="pad:hidden" aria-hidden>{t(mine ? 'resumeShort' : 'takeOver')}</span>
          </Button>
        ) : null}
        {peer.type === 'contact' ? (
          <Button type="button" variant="ghost" size="sm" className="relative shrink-0 px-2 max-pad:px-3 wide:hidden" aria-label={t('customer')} onClick={() => setSheet(true)}>
            <UserRound aria-hidden />
            <span className="max-pad:hidden">{t('customer')}</span>
            {found && canSend ? <span className="absolute right-0.5 top-1 size-2 rounded-full bg-warning" aria-label={t('customerNew')} /> : null}
          </Button>
        ) : null}
      </div>
      {waiting && canSend ? (
        <div className={cn('flex items-center justify-between gap-3 border-b border-border px-4 py-2 text-[13px] flat:border-b-0 flat:bg-transparent flat:p-0', waiting === 'upset' ? 'bg-danger-soft text-destructive' : 'bg-warning-soft text-warning')}>
          <span className="min-w-0 break-words flat:line-clamp-2">{waiting === 'upset' && mood?.why ? t('upsetWhy', { why: mood.why }) : t(waiting === 'human' && peer.type === 'group' ? 'waitingWhy.humanGroup' : `waitingWhy.${waiting}`)}</span>
          <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={t(mine ? 'handledAndResume' : 'handled')} disabled={pausing} onClick={() => void markHandled()}>
            <Check aria-hidden />
            <span className="max-pad:hidden">{t(mine ? 'handledAndResume' : 'handled')}</span>
            <span className="pad:hidden" aria-hidden>{t('handled')}</span>
          </Button>
        </div>
      ) : done && next && canSend ? (
        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted px-4 py-2 text-[13px] text-muted-foreground flat:border-b-0 flat:bg-transparent flat:p-0">
          <span className="min-w-0 truncate">{t('nextUp', { name: next.name })}</span>
          <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => Date.now() - handledAt.current > JUST_OPENED_MS && onOpen(keyOf(next))}>
            {t('goNext')}
            <ArrowRight aria-hidden />
          </Button>
        </div>
      ) : null}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto bg-muted p-4 short:py-2">
        {/* 宽屏上两边的话不要隔得太远 */}
        <div className="mx-auto max-w-[52rem] space-y-3">
        {messages === null && !error ? <LoadingBlock label={t('loading')} lines={4} /> : null}
        {messages?.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t('noMessages')}</p> : null}
        {messages?.map((m, i) => {
          const before = messages[i - 1];
          const newDay = !before || day(before.timestamp) !== day(m.timestamp);
          const speaker = m.role !== 'bot' && m.from && (newDay || before.from !== m.from || before.role === 'bot') ? m.from : null;
          const theirs = m.role !== 'bot';
          const image = extrasOf(m.content ?? []).image;
          const teach = canSend && phrases.canManage && phrases.canAskAi && !theirs ? lessonOf(messages, i) : null;
          const owner = !theirs && m.id.split(':').at(-1)!.startsWith(OWNER_MESSAGE);
          return (
            <Fragment key={m.id}>
            {newDay ? <p className="py-1 text-center text-xs first-letter:uppercase text-muted-foreground">{day(m.timestamp)}</p> : null}
            <div data-id={m.id} className={cn('flex max-w-[85%] flex-col gap-1 sm:max-w-[70%]', !theirs && 'ml-auto items-end')}>
              {image ? (
                <a href={image} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={image} alt="" className="max-h-60 max-w-full rounded-xl border border-border" onError={(e) => (e.currentTarget.hidden = true)} />
                </a>
              ) : null}
              {speaker ? <p className="text-xs font-medium text-muted-foreground">{speaker}</p> : null}
              <p
                className={cn(
                  'w-fit max-w-full whitespace-pre-wrap wrap-anywhere rounded-xl border px-3 py-2 text-sm',
                  theirs ? 'border-border bg-card' : owner ? 'border-transparent bg-primary text-primary-foreground' : 'border-primary-line bg-primary-soft',
                  m.id === upsetBy && 'border-destructive',
                  m.id === hit && 'ring-2 ring-warning',
                )}
              >
                {m.text}
              </p>
              <p className={cn('text-[11px] tabular-nums text-muted-foreground', (m.delivery === 'waiting' || m.delivery === 'lost') && 'text-warning')}>
                {theirs ? null : `${m.from ?? t(m.broadcast ? 'byBroadcast' : !owner ? 'byBot' : team.people.length > 0 ? 'byPerson' : 'byOwner')} · `}
                {clock(m.timestamp)}
                {m.delivery ? ` · ${t(`delivery.${m.delivery}`)}` : null}
                {teach ? (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="relative rounded-sm text-brand underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-1.5 hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:after:-inset-y-3"
                      title={t(`teach.${teach.kind}Hint`)}
                      onClick={() => setLesson(teach)}
                    >
                      {t(`teach.${teach.kind}`)}
                    </button>
                  </>
                ) : null}
              </p>
            </div>
            </Fragment>
          );
        })}
        </div>
      </div>
      <div className="border-t border-border p-3 short:p-2">
        <div className="mx-auto max-w-[52rem] space-y-2">
        {error ? <ErrorAlert error={error} /> : null}
        {canSend && thread?.assignee && thread.assignee !== team.me ? (
          <div className="flex items-center gap-2 rounded-lg bg-warning-soft py-1 pl-3 pr-1 text-[13px] text-warning">
            <p className="min-w-0 flex-1">{t('someoneElse', { name: nameIn(team, thread.assignee) })}</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => void assign(team.me)}>
              {t('becomeMine')}
            </Button>
          </div>
        ) : null}
        {canSend ? (
          <Composer
            botId={botId}
            peer={peer}
            phrases={phrases}
            callName={callName}
            autoFocus={byHand}
            hint={keeps ? t('keepsHint') : phrases.canPush === 'unknown' ? t('mayKeepHint') : !mine && !botPaused && peer.type === 'contact' ? t('pauseHint') : null}
            onSend={send}
            offer={offer}
          />
        ) : null}
        </div>
      </div>
    </div>
      {/* 够宽时一直放在右边，不够宽时点“资料”打开 */}
      <div className={cn('hidden w-80 shrink-0 flex-col border-l border-border 3xl:w-88 min-[140rem]:w-[30rem]', (peer.type === 'contact' || aside) && 'wide:flex')}>
        {peer.type === 'contact' && aside ? (
          <div className="flex min-h-14 shrink-0 items-center border-b border-border px-3">
            <Segmented
              label={t('side')}
              value={side}
              onChange={setSide}
              options={[
                { value: 'customer', label: t('customer') },
                { value: 'bot', label: t('sideBot') },
              ]}
            />
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto">{peer.type === 'contact' && side === 'customer' ? panel : aside}</div>
      </div>
      <TeachDialog botId={botId} lesson={lesson} onClose={() => setLesson(null)} onTell={(text) => setOffer({ text })} />
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side="right" className="overflow-hidden wide:hidden" tabIndex={-1} aria-describedby={undefined} onOpenAutoFocus={(e) => {
          // 不直接停在输入框，手机上会弹出键盘
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}>
          <SheetHeader>
            <SheetTitle>{t('customer')}</SheetTitle>
          </SheetHeader>
          <SheetBody className="overflow-y-auto overscroll-contain p-0">{panel}</SheetBody>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** 会话：左边是谁说了什么、谁在等，右边看完整对话，也可以自己回 */
export function ChatPanel({
  platform,
  botId,
  botPaused,
  noReplies,
  canSend,
  selected,
  onSelect,
  onThreads,
  aside,
  shared,
  notice,
}: {
  platform: string;
  botId: string;
  botPaused: boolean;
  /** 还没设置怎么回答，谁来都不会回 */
  noReplies?: boolean;
  canSend: boolean;
  /** 是别人请我一起接待的：不能群发 */
  shared?: boolean;
  /** 有人在等时，放在列表最上面的提示 */
  notice?: React.ReactNode;
  /** 打开的会话，写成 contact:编号 */
  selected: string | null;
  onSelect: (key: string | null) => void;
  /** 列表更新了，标签上的数字跟着变 */
  onThreads: (threads: ChatThread[]) => void;
  /** 大屏幕上放在对话右边 */
  aside?: React.ReactNode;
}) {
  const t = useTranslations('ChatPanel');
  const [threads, setThreads] = useState<ChatThread[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  /** 电脑上没有选会话时打开在等的人，没有就打开最近的，之后来了新消息也不换走 */
  const [first, setFirst] = useState<string | null>(null);
  const [show, setShow] = useState<'all' | 'waiting' | 'mine'>('all');
  /** 一起接待的人；只有自己时为空 */
  const [team, setTeam] = useState<Team>(NO_TEAM);
  /** 按内容查到的，words 是查的字 */
  const [found, setFound] = useState<{ words: string; threads: ChatThread[] } | null>(null);
  const phrases = usePhrases(botId);
  const told = useRef(onThreads);
  told.current = onThreads;

  const load = useCallback(
    async (quiet = false) => {
      try {
        const data = await getJson<{ threads: ChatThread[]; team?: Team['people']; me?: string }>(`/api/chat/threads?bot_id=${encodeURIComponent(botId)}`, t('loadFailed'));
        setThreads(data.threads);
        setTeam(data.team ? { people: data.team, me: data.me ?? '' } : NO_TEAM);
        if (!data.team) setShow((now) => (now === 'mine' ? 'all' : now));
        told.current(data.threads);
        const top = data.threads.toSorted(inOrder)[0];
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
  useLivePoll(botId, load, { ms: POLL_MS, gapMs: LIST_GAP_MS });

  const [byHand, setByHand] = useState(false);
  const open = (key: string) => {
    setByHand(true);
    onSelect(key);
  };
  // 从记录点进来的会话可能已经不在列表里
  const opened = selected ?? first;
  const waiting = threads?.filter((x) => x.waiting).length ?? 0;
  const words = search.trim().toLowerCase();
  // 在看别的网页时，从浏览器的标签上也看得到有几个人在等
  useEffect(() => {
    if (!waiting) return;
    const title = document.title.replace(/^\(\d+\) /, '');
    document.title = `(${waiting}) ${title}`;
    return () => {
      document.title = document.title.replace(/^\(\d+\) /, '');
    };
  }, [waiting]);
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
  const list = (words ? (found?.words === words ? found.threads : null) : threads)
    ?.filter((x) => show === 'all' || (show === 'mine' ? x.assignee === team.me : x.waiting))
    .toSorted((a, b) => Number(Boolean(b.tag)) - Number(Boolean(a.tag)) || inOrder(a, b));
  // 别的同事在跟的，不用我接着回
  const next = threads?.filter((x) => x.waiting && keyOf(x) !== opened && (!x.assignee || x.assignee === team.me)).toSorted(inOrder)[0];
  const thread = threads?.find((x) => keyOf(x) === opened);
  const peer = useMemo((): Peer | null => {
    if (!opened) return null;
    if (thread) return thread;
    const at = opened.indexOf(':');
    const type = opened.slice(0, at);
    const id = opened.slice(at + 1);
    return type === 'group' || type === 'contact' ? { type, id, name: t(type === 'group' ? 'someGroup' : 'someone', { tail: tailOf(id) }), unnamed: true, nick: '', avatar: null } : null;
  }, [opened, thread, t]);

  if (error && !threads) return <ErrorAlert error={error} onRetry={() => void load()} />;
  if (threads?.length === 0 && !peer) {
    return (
      <Card className="p-5">
        <EmptyState illustration="messages" title={t('emptyTitle')} description={t('empty')} />
      </Card>
    );
  }

  return (
    <Card className={cn('grid gap-0 overflow-hidden p-0 grid-cols-[minmax(0,1fr)] pad:grid-cols-[17rem_minmax(0,1fr)] pad:xl:grid-cols-[20rem_minmax(0,1fr)] pad:3xl:grid-cols-[24rem_minmax(0,1fr)] pad:min-[140rem]:grid-cols-[30rem_minmax(0,1fr)] pad:h-[max(28rem,calc(100dvh-var(--chat-above,15.5rem)))]', selected ? 'h-[calc(100dvh-6rem)] short:h-[calc(100dvh-1rem)]' : 'h-[max(28rem,calc(100dvh-14.5rem))]')} data-chat-open={selected ? '' : undefined}>
      <div className={cn('flex min-h-0 flex-col border-border pad:flex pad:border-r', selected && 'max-pad:hidden')}>
        <div className="space-y-2 border-b border-border p-3 short:flex short:items-center short:gap-2 short:space-y-0">
          <div className="flex gap-2 short:flex-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={search} className="pl-9" aria-label={t('search')} placeholder={t('searchHint')} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {canSend && !shared && canBroadcast(platform) ? <Broadcast botId={botId} platform={platform} /> : null}
          </div>
          <Segmented
            label={t('show')}
            value={show}
            onChange={setShow}
            options={[
              { value: 'all', label: t('all') },
              { value: 'waiting', label: t('waitingCount', { count: waiting }) },
              ...(team.people.length > 0 ? [{ value: 'mine' as const, label: t('mineOnly') }] : []),
            ]}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {waiting > 0 ? notice : null}
          {list ? null : <LoadingBlock label={t('loading')} lines={5} />}
          {list?.length === 0 ? <p className="p-4 text-center text-sm text-muted-foreground">{t(words ? 'noMatch' : show === 'mine' ? 'noneMine' : 'nobodyWaiting')}</p> : null}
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
                      !selected && active && 'pad:border-primary-line pad:bg-primary-soft',
                    )}
                    onClick={() => open(key)}
                  >
                    <PeerAvatar peer={x} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-medium">{x.name}</span>
                        {x.waitingSince && Date.now() - x.waitingSince < 60 * 60_000 ? (
                          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{t('waited', { minutes: Math.max(1, Math.floor((Date.now() - x.waitingSince) / 60_000)) })}</span>
                        ) : (
                          <ShortTime value={x.last.at} className="shrink-0 text-[11px] tabular-nums text-muted-foreground" />
                        )}
                      </span>
                      <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {!active && unsentText(botId, x) ? <span className="text-warning">{t('unsent')} {unsentText(botId, x)}</span> : x.found ?? (x.waiting && x.waiting !== 'new' && x.asked ? x.asked : x.last.from === 'them' ? x.last.text : x.waiting && x.asked ? x.asked : t(x.last.from !== 'owner' ? 'botSaid' : team.people.length > 0 ? 'personSaid' : 'mineSaid', { text: x.last.text }))}
                        </span>
                        {x.assignee && x.assignee !== team.me ? <span className="max-w-20 shrink-0 truncate text-[11px]">{t('handledBy', { name: nameIn(team, x.assignee) })}</span> : null}
                        {x.tag ? <span className="max-w-24 shrink-0 truncate rounded-full bg-primary-soft px-2 text-[11px] leading-5 text-brand">{x.tag}</span> : null}
                        {x.waiting ? (
                          <span className={cn('shrink-0 rounded-full px-2 text-[11px] font-medium leading-5', x.waiting === 'upset' ? 'bg-danger-soft text-destructive' : 'bg-warning-soft text-warning')}>{t(`waitingFor.${x.waiting}`)}</span>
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
      <div className={cn('min-h-0 min-w-0', !selected && 'max-pad:hidden')}>
        {peer ? (
          <Conversation
            key={keyOf(peer)}
            platform={platform}
            botId={botId}
            peer={peer}
            thread={thread}
            team={team}
            next={next}
            phrases={phrases}
            botPaused={botPaused}
            noReplies={noReplies}
            canSend={canSend}
            find={found?.words === words ? words : ''}
            byHand={byHand}
            aside={aside}
            onBack={() => onSelect(null)}
            onOpen={open}
            onChanged={() => void load(true)}
          />
        ) : null}
      </div>
    </Card>
  );
}
