'use client';

import { useEffect, useRef } from 'react';
import { listenLive } from '@/lib/http/listen-live';

type Listener = { onChange: (chat?: string) => void; onLive: (live: boolean) => void };
type Shared = { listeners: Set<Listener>; live: boolean; stop: (() => void) | null };

/** 同一个页面上的几处共用一条连接，浏览器对一个网站同时开的连接有限 */
const shared = new Map<string, Shared>();

function join(botId: string, listener: Listener): () => void {
  let mine = shared.get(botId);
  if (!mine) shared.set(botId, (mine = { listeners: new Set(), live: false, stop: null }));
  const line = mine;
  const setLive = (live: boolean) => {
    line.live = live;
    for (const x of line.listeners) x.onLive(live);
  };
  const sync = () => {
    const wanted = line.listeners.size > 0 && !document.hidden;
    if (wanted && !line.stop) {
      line.stop = listenLive(`/api/chat/live?bot_id=${encodeURIComponent(botId)}`, {
        onChange: (chat) => line.listeners.forEach((x) => x.onChange(chat)),
        onLive: setLive,
      });
    } else if (!wanted && line.stop) {
      line.stop();
      line.stop = null;
      setLive(false);
    }
  };
  line.listeners.add(listener);
  if (line.live) listener.onLive(true);
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    line.listeners.delete(listener);
    document.removeEventListener('visibilitychange', sync);
    sync();
    if (line.listeners.size === 0) shared.delete(botId);
  };
}

/** 连着的时候也隔一会儿来取一次：有的变化只和过了多久有关，也以防漏掉 */
const LIVE_POLL_MS = 15_000;

/**
 * 有变化马上刷新；没连上时隔 ms 刷新一次。页面看不见时不刷新，回来时马上刷新。
 * chat：只看这个会话；gapMs：两次刷新至少隔这么久，消息很密时不一直刷
 */
export function useLivePoll(botId: string, run: (quiet: boolean) => Promise<void>, { ms, chat, gapMs = 0, off }: { ms: number; chat?: string; gapMs?: number; off?: boolean }) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (off) return;
    let busy = false;
    let again = false;
    let gone = false;
    let live = false;
    let last = 0;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (gone || document.hidden) return;
      if (busy) return void (again = true);
      const wait = last + gapMs - Date.now();
      if (wait > 0) return void (soon ??= setTimeout(() => ((soon = undefined), void refresh()), wait));
      busy = true;
      await latest.current(true).catch(() => undefined);
      last = Date.now();
      busy = false;
      if (again) {
        again = false;
        void refresh();
      }
    };
    const leave = join(botId, {
      onChange: (changed) => {
        if (!changed || !chat || changed === chat) void refresh();
      },
      onLive: (now) => {
        live = now;
      },
    });
    const timer = setInterval(() => {
      if (Date.now() - last >= (live ? LIVE_POLL_MS : ms) - 100) void refresh();
    }, ms);
    return () => {
      gone = true;
      leave();
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [botId, ms, chat, gapMs, off]);
}
