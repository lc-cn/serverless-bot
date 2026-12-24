'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Loader2, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { LocalTime } from '@/components/ui/local-time';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { errorText } from '@/lib/http/api-wire-error';
import type { RunLogEntry } from '@/lib/kv/run-log';
import { cn } from '@/lib/shared/utils';
import { sendJson } from '@/lib/http/send-json';
import { AutoReplies, type ReplyOptions } from './auto-replies';
import { BotSettingsForm } from './bot-settings-form';
import { BotStats } from './bot-stats';
import { Knowledge } from './knowledge';
import { RunLogList } from './run-log-list';

/** 与 bot-settings 里的 PAUSE_FOREVER 一致 */
const PAUSE_FOREVER = 253402300799000;

type Peer = { type: 'group' | 'contact'; id: string; name: string };
type Message = { id: string; role: 'user' | 'bot' | 'system'; text: string; timestamp: number };

async function getJson<T>(url: string, fallback: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(data, fallback));
  return data as T;
}

const reason = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** 页面可见时定时刷新 */
function usePoll(run: (quiet: boolean) => Promise<void>, ms: number) {
  useEffect(() => {
    let busy = false;
    const timer = setInterval(async () => {
      if (busy || document.hidden) return;
      busy = true;
      await run(true);
      busy = false;
    }, ms);
    return () => clearInterval(timer);
  }, [run, ms]);
}

function ErrorLine({ text }: { text: string }) {
  return text ? (
    <Alert variant="destructive">
      <AlertDescription className="break-words">{text}</AlertDescription>
    </Alert>
  ) : null;
}

function RunLog({ query }: { query: string }) {
  const t = useTranslations('BotHomeClient');
  const [entries, setEntries] = useState<RunLogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getJson<{ logs: RunLogEntry[] }>(`/api/logs/events?${query}&limit=50`, t('loadFailed'));
      setEntries(data.logs);
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [query, t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t('logHint')}</p>
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={load}>
            {t('refresh')}
          </Button>
        </div>
        <ErrorLine text={error} />
        {entries ? <RunLogList entries={entries} /> : null}
      </CardContent>
    </Card>
  );
}

function Conversation({
  platform,
  botId,
  peer,
  canSend,
  onBack,
}: {
  platform: string;
  botId: string;
  peer: Peer;
  canSend: boolean;
  onBack: () => void;
}) {
  const t = useTranslations('BotHomeClient');
  const [messages, setMessages] = useState<Message[]>([]);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [pausing, setPausing] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null);

  // quiet：定时刷新，不显示加载状态，偶尔失败也不提示
  const load = useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true);
      setError('');
    }
    try {
      const query = new URLSearchParams({ platform, bot_id: botId, peer_id: peer.id, peer_type: peer.type });
      const data = await getJson<{ messages: Message[]; pausedUntil: number | null }>(
        `/api/chat/messages?${query}`,
        t('loadFailed'),
      );
      setPausedUntil(data.pausedUntil);
      // 接口返回新的在前，聊天里旧的在上面
      setMessages((data.messages ?? []).toReversed().sort((a, b) => a.timestamp - b.timestamp));
    } catch (e) {
      if (!quiet) setError(reason(e, t('loadFailed')));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [platform, botId, peer.id, peer.type, t]);

  useEffect(() => {
    void load();
  }, [load]);
  usePoll(load, 5_000);

  const setPaused = async (paused: boolean) => {
    setPausing(true);
    const data = await sendJson<{ pausedUntil: number | null }>(
      '/api/chat/pause',
      'PUT',
      { bot_id: botId, peer_id: peer.id, peer_type: peer.type, paused },
      t('pauseFailed'),
    );
    if (data) setPausedUntil(data.pausedUntil);
    setPausing(false);
  };

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setError('');
    try {
      const res = await fetch('/api/chat/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, bot_id: botId, text, peer_id: peer.id, peer_type: peer.type }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        setMessages((prev) => [...prev, data.message]);
        setPausedUntil(data.pausedUntil);
        setText('');
      } else {
        setError(errorText(data, t('sendFailed')));
      }
    } catch {
      setError(t('sendFailed'));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Button type="button" variant="ghost" size="icon" className="md:hidden" aria-label={t('backToList')} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{peer.name}</span>
        <Button type="button" variant="ghost" size="icon" disabled={loading} aria-label={t('refresh')} title={t('refresh')} onClick={() => void load()}>
          <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 && !loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('noMessages')}</p>
        ) : null}
        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              'w-fit max-w-[85%] rounded-lg px-3 py-2 sm:max-w-[70%]',
              m.role === 'bot' ? 'ml-auto bg-primary text-primary-foreground' : 'bg-muted',
            )}
          >
            <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>
            <p className="mt-1 text-[11px] opacity-70">
              <LocalTime value={m.timestamp} />
            </p>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <div className="space-y-2 border-t border-border p-3">
        <ErrorLine text={error} />
        {canSend ? (
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {pausedUntil === null
                ? t(peer.type === 'contact' ? 'autoOnContact' : 'autoOn')
                : pausedUntil >= PAUSE_FOREVER
                  ? t('autoOff')
                  : t.rich('autoOffUntil', { time: () => <LocalTime value={pausedUntil} /> })}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={pausing} onClick={() => void setPaused(pausedUntil === null)}>
              {t(pausedUntil === null ? 'pause' : 'resume')}
            </Button>
          </div>
        ) : null}
        {canSend ? (
          <form onSubmit={send} className="flex gap-2">
            <Input
              value={text}
              aria-label={t('inputPlaceholder')}
              placeholder={t('inputPlaceholder')}
              onChange={(e) => setText(e.target.value)}
            />
            <Button type="submit" disabled={sending || !text.trim()}>
              {sending ? <Loader2 className="size-4 animate-spin" aria-label={t('sending')} /> : t('send')}
            </Button>
          </form>
        ) : null}
      </div>
    </div>
  );
}

export function BotHomeClient({
  platform,
  botId,
  canSend,
  canEditReplies,
  replyOptions,
}: {
  platform: string;
  botId: string;
  canSend: boolean;
  canEditReplies: boolean;
  replyOptions: ReplyOptions;
}) {
  const t = useTranslations('BotHomeClient');
  const [peers, setPeers] = useState<Peer[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Peer | null>(null);
  const query = new URLSearchParams({ platform, bot_id: botId }).toString();

  const loadPeers = useCallback(
    async (quiet = false) => {
      try {
        const [c, g] = await Promise.all([
          getJson<{ contacts: { id: string; name: string }[] }>(`/api/chat/contacts?${query}`, t('loadFailed')),
          getJson<{ groups: { id: string; name: string }[] }>(`/api/chat/groups?${query}`, t('loadFailed')),
        ]);
        setPeers([
          ...(g.groups ?? []).map(({ id, name }): Peer => ({ type: 'group', id, name })),
          ...(c.contacts ?? []).map(({ id, name }): Peer => ({ type: 'contact', id, name })),
        ]);
      } catch (e) {
        if (!quiet) setError(reason(e, t('loadFailed')));
      }
    },
    [query, t],
  );

  useEffect(() => {
    void loadPeers();
  }, [loadPeers]);
  usePoll(loadPeers, 20_000);

  return (
    <Tabs defaultValue="replies">
      <div className="overflow-x-auto">
        <TabsList>
          <TabsTrigger value="replies">{t('tabReplies')}</TabsTrigger>
          <TabsTrigger value="knowledge">{t('tabKnowledge')}</TabsTrigger>
          <TabsTrigger value="chat">{t('tabChat')}</TabsTrigger>
          <TabsTrigger value="stats">{t('tabStats')}</TabsTrigger>
          <TabsTrigger value="log">{t('tabLog')}</TabsTrigger>
          <TabsTrigger value="settings">{t('tabSettings')}</TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="replies">
        <AutoReplies bot={{ id: botId, platform }} options={replyOptions} canEdit={canEditReplies} />
      </TabsContent>

      <TabsContent value="knowledge">
        <Knowledge botId={botId} canEdit={canSend} />
      </TabsContent>

      <TabsContent value="stats">
        <BotStats botId={botId} />
      </TabsContent>

      <TabsContent value="settings">
        <BotSettingsForm bot={{ id: botId, platform }} canEdit={canSend} />
      </TabsContent>

      <TabsContent value="chat" className="space-y-3">
        <ErrorLine text={error} />
        <Card className="grid h-[min(640px,70dvh)] overflow-hidden md:grid-cols-[240px_1fr]">
          <div className={cn('min-h-0 overflow-y-auto border-border p-2 md:block md:border-r', selected && 'hidden')}>
            {peers?.length === 0 ? <p className="p-3 text-sm text-muted-foreground">{t('emptyPeers')}</p> : null}
            {(['group', 'contact'] as const).map((type) => {
              const list = peers?.filter((p) => p.type === type) ?? [];
              return list.length === 0 ? null : (
                <div key={type} className="mb-2">
                  <p className="px-3 py-1.5 text-xs text-muted-foreground">{t(`section.${type}`)}</p>
                  {list.map((p) => (
                    <Button
                      key={p.id}
                      type="button"
                      variant={selected?.type === p.type && selected.id === p.id ? 'secondary' : 'ghost'}
                      className="w-full justify-start"
                      onClick={() => setSelected(p)}
                    >
                      <span className="truncate">{p.name}</span>
                    </Button>
                  ))}
                </div>
              );
            })}
          </div>
          <div className={cn('min-h-0 min-w-0 md:block', !selected && 'hidden')}>
            {selected ? (
              <Conversation
                key={`${selected.type}-${selected.id}`}
                platform={platform}
                botId={botId}
                peer={selected}
                canSend={canSend}
                onBack={() => setSelected(null)}
              />
            ) : (
              <p className="flex h-full items-center justify-center text-sm text-muted-foreground">{t('selectPeer')}</p>
            )}
          </div>
        </Card>
      </TabsContent>

      <TabsContent value="log">
        <RunLog query={query} />
      </TabsContent>
    </Tabs>
  );
}
