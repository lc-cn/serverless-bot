'use client';

import { useLayoutEffect, useSyncExternalStore } from 'react';

/** 顶栏在布局里，不知道页面上是哪个机器人；页面把名字放到这里 */
type Crumb = { label: string; /** 在里面更深一层时，点名字回到这里 */ href?: string };
let current: Crumb | null = null;
const listeners = new Set<() => void>();
const set = (crumb: Crumb | null) => {
  current = crumb;
  for (const notify of listeners) notify();
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

export const usePageCrumb = () => useSyncExternalStore(subscribe, () => current, () => null);

/** 告诉顶栏现在是哪个机器人 */
export function PageCrumb({ label, href }: Crumb) {
  useLayoutEffect(() => {
    set({ label, href });
    return () => set(null);
  }, [label, href]);
  return null;
}
