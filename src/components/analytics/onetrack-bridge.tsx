'use client';

import { useEffect, useRef } from 'react';
import { useSession } from 'next-auth/react';

declare global {
  interface Window {
    OneTrack?: {
      version: string;
      id: string;
      track: (eventName: string, props?: Record<string, string | number | boolean>) => boolean;
      identify: (userId: string) => void;
      reset: () => void;
      getDistinctId: () => string;
    };
  }
}

export function trackOneTrackClient(
  eventName: string,
  props: Record<string, string | number | boolean | undefined>,
): void {
  if (typeof window === 'undefined') return;
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    clean[k] = v;
  }
  window.OneTrack?.track(eventName, clean);
}

function syncAnonCookie(): void {
  try {
    const aid = window.localStorage.getItem('onetrack_aid')?.trim();
    if (!aid || aid.length > 256) return;
    document.cookie = `onetrack_aid=${encodeURIComponent(aid)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch {
    // ignore storage/cookie errors
  }
}

export function OneTrackBridge() {
  const { data: session } = useSession();
  const identifiedRef = useRef<string | null>(null);
  const userId = (session?.user as { id?: string } | undefined)?.id?.trim() || '';

  useEffect(() => {
    syncAnonCookie();
    const timer = window.setTimeout(syncAnonCookie, 1000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!userId || identifiedRef.current === userId) return;
    let attempts = 0;
    let timer: number | undefined;
    const tryIdentify = () => {
      syncAnonCookie();
      if (window.OneTrack?.identify) {
        window.OneTrack.identify(userId);
        identifiedRef.current = userId;
        return;
      }
      attempts += 1;
      if (attempts < 6) {
        timer = window.setTimeout(tryIdentify, 400);
      }
    };
    tryIdentify();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [userId]);

  return null;
}
