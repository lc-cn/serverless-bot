'use client';

import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'developer-mode';
const EVENT = 'developer-mode-change';

const subscribe = (onChange: () => void) => {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
};

const read = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

/** 开发者模式：侧栏里显示触发器、流程、流水线等底层页面，默认关闭，只记在这台设备上 */
export function useDeveloperMode(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, read, () => false);
  const set = useCallback((next: boolean) => {
    try {
      localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
      /* 存不下时只是不记住 */
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on, set];
}
