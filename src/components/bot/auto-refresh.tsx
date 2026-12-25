'use client';

import { useCallback } from 'react';
import { usePoll } from './use-poll';
import { useRefresh } from './use-refresh';

/** 首页停着不动时也会更新，看得到新来的人 */
export function AutoRefresh({ ms = 15_000 }: { ms?: number }) {
  const refresh = useRefresh();
  usePoll(useCallback(async () => refresh(), [refresh]), ms);
  return null;
}
