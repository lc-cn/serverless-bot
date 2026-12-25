'use client';

import { useLayoutEffect, useSyncExternalStore } from 'react';

/** 顶栏在布局里，不知道页面上是哪个机器人；页面把名字放到这里 */
let current: string | null = null;
const listeners = new Set<() => void>();
const set = (label: string | null) => {
  current = label;
  for (const notify of listeners) notify();
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

export const usePageCrumb = () => useSyncExternalStore(subscribe, () => current, () => null);

/** 告诉顶栏当前页面的名字 */
export function PageCrumb({ label }: { label: string }) {
  useLayoutEffect(() => {
    set(label);
    return () => set(null);
  }, [label]);
  return null;
}
