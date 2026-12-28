import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { staleCache } from './stale-cache';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const make = (name: string, load: () => Promise<string>) => staleCache(name, load, { freshMs: 1_000, staleMs: 10_000 });

it('有点旧的先用着，同时在后台更新；太旧的等新的', async () => {
  let value = 'a';
  const load = vi.fn(async () => value);
  const cache = make('t1', load);
  expect(await cache.get('k')).toBe('a');
  value = 'b';
  expect(await cache.get('k')).toBe('a');
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2_000);
  expect(await cache.get('k')).toBe('a');
  await vi.advanceTimersByTimeAsync(0);
  expect(await cache.get('k')).toBe('b');
  value = 'c';
  vi.advanceTimersByTime(20_000);
  expect(await cache.get('k')).toBe('c');
});

it('改了以后马上用新的，之前开始的读取不会把旧的放回来', async () => {
  let finish = (_: string) => {};
  const load = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
  const cache = make('t2', load);
  const old = cache.get('k');
  const finishOld = finish;
  cache.clear();
  const fresh = cache.get('k');
  finish('new');
  expect(await fresh).toBe('new');
  finishOld('old');
  expect(await old).toBe('old');
  expect(await cache.get('k')).toBe('new');
});

it('后台更新失败时接着用原来的', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const load = vi.fn().mockResolvedValueOnce('a').mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce('b');
  const cache = make('t3', load);
  await cache.get('k');
  vi.advanceTimersByTime(2_000);
  expect(await cache.get('k')).toBe('a');
  await vi.advanceTimersByTimeAsync(0);
  expect(await cache.get('k')).toBe('a');
});
