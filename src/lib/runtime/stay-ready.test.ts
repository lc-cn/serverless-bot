import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  remote: true,
  queryOne: vi.fn(async (): Promise<unknown> => ({ ok: 1 })),
  bots: [] as unknown[],
  snapshot: vi.fn(async () => ({ flows: [{ enabled: true, llmAgentId: 'a' }, { enabled: false, llmAgentId: 'off' }], jobs: [], triggers: [] })),
  warm: vi.fn(async () => {}),
}));
vi.mock('@/lib/database/db', () => ({ db: { queryOne: h.queryOne }, getDatabaseEngine: () => 'libsql', resolvePrimarySqlConfig: () => ({ isFile: !h.remote }) }));
vi.mock('@/lib/persistence', () => ({ storage: { getBots: async () => h.bots, getBot: async () => null, getWebhookFlowRuntimeSnapshot: h.snapshot } }));
vi.mock('@/lib/persistence/data', () => ({ warmLlmAgent: h.warm }));
vi.mock('@/lib/bots/bot-settings', () => ({ getBotSettings: async () => ({}) }));
vi.mock('@/lib/bots/knowledge', () => ({ readDocuments: async () => [] }));
vi.mock('@/lib/canvas/store', () => ({ loadCanvasFlows: async () => ({}) }));
vi.mock('@/lib/platform-settings', () => ({ getPlatformSettings: async () => ({}) }));

import { stayReady } from './stay-ready';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.remote = true;
  h.bots = [
    { id: '1', platform: 'web', enabled: true, ownerId: 'o' },
    { id: '2', platform: 'web', enabled: false, ownerId: 'o' },
  ];
});
afterEach(() => vi.useRealTimers());

it('先读好启用的机器人和它在用的 Agent', async () => {
  await stayReady();
  expect(h.snapshot).toHaveBeenCalledTimes(1);
  expect(h.warm.mock.calls).toEqual([['a', 'o']]);
});

it('隔一会儿问一次远端数据库，断开了也不出错；本地文件不用', async () => {
  h.queryOne.mockRejectedValue(new Error('断开'));
  await stayReady();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.queryOne).toHaveBeenCalledTimes(3);
  vi.clearAllTimers();
  h.queryOne.mockClear();
  h.remote = false;
  await stayReady();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.queryOne).not.toHaveBeenCalled();
});

it('读取失败不影响启动', async () => {
  h.snapshot.mockRejectedValueOnce(new Error('x'));
  await expect(stayReady()).resolves.toBeUndefined();
});
