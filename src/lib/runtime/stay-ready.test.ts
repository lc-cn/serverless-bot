import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  bots: [] as unknown[],
  snapshot: vi.fn(async () => ({ flows: [{ enabled: true, llmAgentId: 'a' }, { enabled: false, llmAgentId: 'off' }], jobs: [], triggers: [] })),
  warm: vi.fn(async () => {}),
}));
vi.mock('@/lib/persistence', () => ({ storage: { getBots: async () => h.bots, getBot: async () => null, getWebhookFlowRuntimeSnapshot: h.snapshot } }));
vi.mock('@/lib/persistence/data', () => ({ warmLlmAgent: h.warm }));
vi.mock('@/lib/bots/bot-settings', () => ({ getBotSettings: async () => ({}) }));
vi.mock('@/lib/bots/knowledge', () => ({ readDocuments: async () => [] }));
vi.mock('@/lib/canvas/store', () => ({ loadCanvasFlows: async () => ({}) }));
vi.mock('@/lib/platform-settings', () => ({ getPlatformSettings: async () => ({}) }));

import { stayReady } from './stay-ready';

beforeEach(() => {
  vi.clearAllMocks();
  h.bots = [
    { id: '1', platform: 'web', enabled: true, ownerId: 'o' },
    { id: '2', platform: 'web', enabled: false, ownerId: 'o' },
  ];
});

it('先读好启用的机器人和它在用的 Agent', async () => {
  await stayReady();
  expect(h.snapshot).toHaveBeenCalledTimes(1);
  expect(h.warm.mock.calls).toEqual([['a', 'o']]);
});

it('一个机器人读取失败，不影响后面的', async () => {
  h.bots = [h.bots[0], { id: '3', platform: 'web', enabled: true, ownerId: 'p' }];
  h.snapshot.mockRejectedValueOnce(new Error('x'));
  await stayReady();
  expect(h.warm.mock.calls).toEqual([['a', 'p']]);
});
