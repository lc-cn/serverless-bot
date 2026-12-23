import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { TelegramBot } from '@/adapters/telegram/bot';
import type { PlatformSettings } from '@/lib/platform-settings';

const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, snapshot: {} as Record<string, unknown> }));

vi.mock('@/lib/platform-settings', async (orig) => {
  const m = await orig<typeof import('@/lib/platform-settings')>();
  return {
    ...m,
    getPlatformSettings: async () => ({ ...m.DEFAULT_PLATFORM_SETTINGS, ...h.settings }) as PlatformSettings,
  };
});
vi.mock('@/lib/persistence', () => ({
  storage: {
    getBot: async () => ({
      id: 'b', platform: 'telegram', name: 'n', enabled: true,
      config: { accessToken: 't', secret: 's' }, createdAt: 0, updatedAt: 0,
    }),
    getAdapter: async () => null,
    getWebhookFlowRuntimeSnapshot: async () => h.snapshot,
  },
  getChatStore: () => ({ upsertContact: async () => {}, upsertGroup: async () => {}, appendMessage: async () => {} }),
}));

import { POST as webhook } from '@/app/api/webhook/[platform]/[bot_id]/route';
import { POST as worker } from '@/app/api/internal/flow-queue/worker/route';
import { getFlowQueueMetrics } from './webhook-flow-queue';

let updateId = 0;
const deliver = (id: number) =>
  webhook(
    new NextRequest('http://x/api/webhook/telegram/b', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: id,
        message: { message_id: id, date: 1, chat: { id: 1, type: 'private' }, from: { id: 1, first_name: 'u' }, text: 'hi' },
      }),
    }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'b' }) },
  );
const runWorker = async () =>
  (await worker(new NextRequest('http://x/api/internal/flow-queue/worker', { method: 'POST' }))).json();

const job = (id: string) => ({
  id, name: id, enabled: true,
  steps: [{ id: `s-${id}`, type: 'hardcode', name: id, order: 0, config: { content: id } }],
});
const flow = (id: string, jobIds: string[]) => ({
  id, name: id, enabled: true, eventType: 'message', priority: 0, triggerIds: ['t'], targetKind: 'job', jobIds,
});

let sent: string[];
let failing: Set<string>;

beforeEach(async () => {
  vi.restoreAllMocks();
  process.env.KV_BACKEND = 'memory';
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  sent = [];
  failing = new Set();
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(async (_t, message) => {
    const text = String((message[0].data as { text: string }).text);
    if (failing.has(text)) return { success: false, error: `boom ${text}` };
    sent.push(text);
    return { success: true };
  });
  h.settings = {};
  h.snapshot = {
    flows: [flow('f1', ['ok']), flow('f2', ['bad', 'after'])],
    jobs: [job('ok'), job('bad'), job('after')],
    triggers: [{ id: 't', name: 't', enabled: true, eventType: 'message', match: { type: 'always', pattern: '' }, permission: { allowRoles: ['normal'], allowEnvironments: ['private'] } }],
  };
  updateId += 10;
});

describe('同步模式', () => {
  it('同一事件重发只处理一次', async () => {
    expect((await deliver(updateId)).status).toBe(200);
    expect((await deliver(updateId)).status).toBe(200);
    expect(sent).toEqual(['ok', 'bad', 'after']);
    await deliver(updateId + 1);
    expect(sent).toHaveLength(6);
  });

  it('处理中途抛错时返回 500，重发后可再次处理', async () => {
    const good = h.snapshot;
    h.snapshot = null as never;
    expect((await deliver(updateId)).status).toBe(500);
    h.snapshot = good;
    expect((await deliver(updateId)).status).toBe(200);
    expect(sent).toEqual(['ok', 'bad', 'after']);
  });

  it('「成功后才去重」：失败可重发，成功后跳过', async () => {
    h.settings = { webhookFlowDedupeOnSuccessOnly: true };
    failing.add('bad');
    await deliver(updateId);
    expect(sent).toEqual(['ok']);
    failing.clear();
    await deliver(updateId);
    expect(sent).toEqual(['ok', 'ok', 'bad', 'after']);
    await deliver(updateId);
    expect(sent).toHaveLength(4);
  });
});

describe('异步模式', () => {
  it('步骤失败会重试，且只重试失败的流程', async () => {
    h.settings = { webhookFlowAsync: true, flowWorkerBatch: 1 };
    failing.add('bad');
    await deliver(updateId);
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 1, retried: 1, dlqPushed: 0 });
    expect(sent).toEqual(['ok']);
    failing.clear();
    expect(await runWorker()).toMatchObject({ processed: 1, retried: 0 });
    expect(sent).toEqual(['ok', 'bad', 'after']);
    expect((await getFlowQueueMetrics()).queueLen).toBe(0);
  });

  it('一直失败时进入死信', async () => {
    h.settings = { webhookFlowAsync: true, flowWorkerMaxAttempts: 2 };
    failing.add('bad');
    const before = (await getFlowQueueMetrics()).dlqLen;
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 2, retried: 1, dlqPushed: 1 });
    expect((await getFlowQueueMetrics()).dlqLen).toBe(before + 1);
    expect(sent).toEqual(['ok']);
  });

  it('「成功后才去重」：重复入队的事件由 worker 跳过', async () => {
    h.settings = { webhookFlowAsync: true, webhookFlowDedupeOnSuccessOnly: true };
    await deliver(updateId);
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 2, retried: 0 });
    expect(sent).toEqual(['ok', 'bad', 'after']);
  });
});
