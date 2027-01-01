'use client';

import { useEffect } from 'react';

/** 页面可见时定时刷新；off 时先停着 */
export function usePoll(run: (quiet: boolean) => Promise<void>, ms: number, off = false) {
  useEffect(() => {
    if (off) return;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy || document.hidden) return;
      busy = true;
      await run(true);
      busy = false;
    }, ms);
    return () => clearInterval(timer);
  }, [run, ms, off]);
}
