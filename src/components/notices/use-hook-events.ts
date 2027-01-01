'use client';

import { useCallback, useEffect, useState } from 'react';
import { needsFields, type HookConfig } from '@/lib/notices/hook/config';
import type { NoticeItem } from '@/lib/notices/settings';

export type HookEvent = { id: string; at: number; raw?: string; items: NoticeItem[] };
export type Received = { events: HookEvent[] | null; waiting: boolean; reload: () => void };

const EVERY_MS = 4_000;
/** 一直开着页面也不会一直问 */
const MAX_TRIES = 150;

/** 最近收到的。还没收到、或者还在选要发哪几项时，隔几秒看一次 */
export function useHookEvents(noticeId: string | undefined, config: HookConfig): Received {
  const [events, setEvents] = useState<HookEvent[] | null>(null);
  const [round, setRound] = useState(0);
  const [waiting, setWaiting] = useState(true);
  const watch = !events?.length || needsFields(config);

  useEffect(() => {
    if (!noticeId) return;
    let stale = false;
    let tries = 0;
    const load = async () => {
      const res = await fetch(`/api/notices/${noticeId}/events?raw=1`, { cache: 'no-store' }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      if (!stale && Array.isArray(data?.events)) setEvents(data.events);
    };
    void load();
    if (!watch) return () => void (stale = true);
    setWaiting(true);
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (++tries <= MAX_TRIES) return void load();
      setWaiting(false);
      clearInterval(timer);
    }, EVERY_MS);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [noticeId, watch, round]);

  return { events, waiting, reload: useCallback(() => setRound((n) => n + 1), []) };
}
