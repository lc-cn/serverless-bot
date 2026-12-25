'use client';

import { useCallback, useEffect, useRef, useTransition } from 'react';
import { useRouter } from '@/i18n/navigation';

/** 重新取这一页的数据，停在原来的位置。切换过标签后，Next.js 刷新时会滚回顶部 */
export function useRefresh(): () => void {
  const router = useRouter();
  const [pending, start] = useTransition();
  const top = useRef<number | null>(null);
  useEffect(() => {
    const main = document.getElementById('main');
    if (pending || top.current === null || !main) return;
    main.scrollTop = top.current;
    // 外框本身不该滚动，scrollIntoView 会把它也推上去
    for (let box = main.parentElement; box; box = box.parentElement) box.scrollTop = 0;
    top.current = null;
  }, [pending]);
  return useCallback(() => {
    top.current = document.getElementById('main')?.scrollTop ?? null;
    start(() => router.refresh());
  }, [router]);
}
