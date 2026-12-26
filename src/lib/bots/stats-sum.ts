import type { StatsSlot } from './bot-stats';

const KEYS = ['received', 'replied', 'ai', 'failed', 'needed', 'handed', 'filled'] as const;

/** solved：机器人自己答好、不用主人管的 */
export function sumStats(slots: StatsSlot[]) {
  const sum = { received: 0, replied: 0, ai: 0, failed: 0, needed: 0, handed: 0, filled: 0 };
  for (const slot of slots) for (const key of KEYS) sum[key] += slot[key];
  return { ...sum, solved: Math.max(0, sum.replied - sum.handed) };
}
