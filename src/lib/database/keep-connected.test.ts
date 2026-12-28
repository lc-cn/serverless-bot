import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ remote: true, queryOne: vi.fn(async (): Promise<unknown> => ({ ok: 1 })) }));
vi.mock('./db', () => ({ db: { queryOne: h.queryOne }, getDatabaseEngine: () => 'libsql', resolvePrimarySqlConfig: () => ({ isFile: !h.remote }) }));

import { keepDbConnected } from './keep-connected';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('LONG_RUNNING', '1');
  h.remote = true;
  h.queryOne.mockReset().mockResolvedValue({ ok: 1 });
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(300_000);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('收到消息马上连好，聊天期间保持，没人说话两分钟后停下，再来消息又连上', async () => {
  keepDbConnected();
  keepDbConnected();
  expect(h.queryOne).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(60_000);
  keepDbConnected();
  await vi.advanceTimersByTimeAsync(119_000);
  expect(h.queryOne.mock.calls.length).toBeGreaterThan(6 * 70);
  await vi.advanceTimersByTimeAsync(5_000);
  const stopped = h.queryOne.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.queryOne).toHaveBeenCalledTimes(stopped);
  keepDbConnected();
  expect(h.queryOne).toHaveBeenCalledTimes(stopped + 6);
});

it('数据库连不上时不叠加，也不报错', async () => {
  h.queryOne.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(new Error('断开')), 30_000)));
  keepDbConnected();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(h.queryOne).toHaveBeenCalledTimes(6);
  h.queryOne.mockResolvedValue({ ok: 1 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.queryOne.mock.calls.length).toBeGreaterThan(6);
});

it('本地数据库和不常驻的部署不用', () => {
  h.remote = false;
  keepDbConnected();
  h.remote = true;
  vi.stubEnv('LONG_RUNNING', '');
  keepDbConnected();
  expect(h.queryOne).not.toHaveBeenCalled();
});
