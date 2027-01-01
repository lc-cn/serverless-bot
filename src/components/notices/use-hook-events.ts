'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { needsFields, type HookConfig } from '@/lib/notices/hook/config';
import { readRaw } from '@/lib/notices/hook/fields';
import type { NoticeItem } from '@/lib/notices/settings';

export type HookEvent = { id: string; at: number; raw?: string; items: NoticeItem[] };
export type Received = { events: HookEvent[] | null; waiting: boolean; /** 还在选要发哪几项 */ choosing: boolean; /** 换地址以前收到的不算接通 */ since: number; setSince: (at: number) => void; reload: () => void };

export const RECEIVED = 'notice-received';
const EVERY_MS = 4_000;
/** 一直开着页面也不会一直问 */
const MAX_TRIES = 150;

/** 最近收到的。还没收到、或者还在选要发哪几项时，隔几秒看一次 */
export function useHookEvents(noticeId: string | undefined, config: HookConfig): Received {
  const [events, setEvents] = useState<HookEvent[] | null>(null);
  const newest = useRef<string>(undefined);
  const [round, setRound] = useState(0);
  const [waiting, setWaiting] = useState(true);
  const [since, setSince] = useState(0);
  // 认不出的格式，也要等主人选好
  const latest = readRaw(events?.[0]?.raw);
  const choosing = needsFields(config) || (config.app === 'other' && !config.fields.length && latest?.known === false);
  const watch = !events?.some((x) => x.at > since) || choosing;

  useEffect(() => {
    if (!noticeId) return;
    let stale = false;
    let tries = 0;
    const load = async () => {
      const res = await fetch(`/api/notices/${noticeId}/events?raw=1`, { cache: 'no-store' }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      if (stale || !Array.isArray(data?.events)) return;
      setEvents(data.events);
      // 下面的“最近收到”跟着更新
      if (data.events[0]?.id !== newest.current) window.dispatchEvent(new Event(RECEIVED));
      newest.current = data.events[0]?.id;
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

  return { events, waiting, choosing, since, setSince, reload: useCallback(() => setRound((n) => n + 1), []) };
}
