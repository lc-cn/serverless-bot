'use client';

import { useEffect } from 'react';

/** 页面可见时定时刷新 */
export function usePoll(run: (quiet: boolean) => Promise<void>, ms: number) {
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
