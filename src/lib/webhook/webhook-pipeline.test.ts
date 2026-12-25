import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { TelegramBot } from '@/adapters/telegram/bot';
import type { PlatformSettings } from '@/lib/platform-settings';

const h = vi.hoisted(() => ({ agent: null as unknown, history: [] as { role: string; text: string }[], settings: {} as Record<string, unknown>, snapshot: {} as Record<string, unknown> }));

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
      ownerId: 'u', config: { accessToken: 't', secret: 's' }, createdAt: 0, updatedAt: 0,
    }),
    getAdapter: async () => null,
    getWebhookFlowRuntimeSnapshot: async () => h.snapshot,
    // 连接两个 MCP 服务，次数不够时抛错
    getLlmAgentRuntime: async (_a: string, _o: string, opts: { beforeMcpConnect: () => Promise<void> }) => {
      if (h.agent) return h.agent;
      await opts.beforeMcpConnect();
      await opts.beforeMcpConnect();
    },
  },
  getChatStore: () => ({ upsertContact: async () => {}, upsertGroup: async () => {}, appendMessage: async ({ message }: { message: { role: string; text: string } }) => void h.history.push({ role: message.role, text: message.text }) }),
}));

import { POST as webhook } from '@/app/api/webhook/[platform]/[bot_id]/route';
import { POST as worker } from '@/app/api/internal/flow-queue/worker/route';
import * as kvRuntime from '@/lib/kv/kv-runtime';
import { FakeUpstash } from '@/lib/kv/fake-upstash';
import { getFlowQueueMetrics } from './webhook-flow-queue';

let upstash: FakeUpstash;

/** 每个用例使用全新的 KV；upstash 走真实客户端，只替换网络层 */
function useBackend(backend: string) {
  kvRuntime.resetKvForTests();
  if (backend === 'memory') {
    vi.stubEnv('KV_BACKEND', 'memory');
    return;
  }
  vi.stubEnv('KV_BACKEND', '');
  vi.stubEnv('KV_REST_API_URL', 'http://upstash.test');
  vi.stubEnv('KV_REST_API_TOKEN', 't');
  upstash = new FakeUpstash();
  vi.stubGlobal('fetch', upstash.fetch);
}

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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
  h.agent = null;
  h.history = [];
  h.snapshot = {
    flows: [flow('f1', ['ok']), flow('f2', ['bad', 'after'])],
    jobs: [job('ok'), job('bad'), job('after')],
    triggers: [{ id: 't', name: 't', enabled: true, eventType: 'message', match: { type: 'always', pattern: '' }, permission: { allowRoles: ['normal'], allowEnvironments: ['private'] } }],
  };
  updateId += 10;
});

describe.each(['memory', 'upstash'])('同步模式（%s）', (backend) => {
  beforeEach(() => useBackend(backend));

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

  it('处理期间的重发返回 503，处理完后按重复跳过', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    vi.mocked(TelegramBot.prototype.sendMessage).mockImplementationOnce(async () => {
      await gate;
      sent.push('ok');
      return { success: true };
    });
    const first = deliver(updateId);
    await vi.waitFor(() => expect(TelegramBot.prototype.sendMessage).toHaveBeenCalled());
    expect((await deliver(updateId)).status).toBe(503);
    finish();
    expect((await first).status).toBe(200);
    expect((await deliver(updateId)).status).toBe(200);
    expect(sent).toEqual(['ok', 'bad', 'after']);
  });

  it('进程被强杀后，占用过期即可重新处理', async () => {
    vi.mocked(TelegramBot.prototype.sendMessage).mockImplementationOnce(() => new Promise(() => {}));
    void deliver(updateId);
    await vi.waitFor(() => expect(TelegramBot.prototype.sendMessage).toHaveBeenCalled());
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 331_000);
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

describe.each(['memory', 'upstash'])('异步模式（%s）', (backend) => {
  beforeEach(() => useBackend(backend));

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

  it('流程引用已停用的 Job 时不重试', async () => {
    h.settings = { webhookFlowAsync: true };
    h.snapshot = { ...h.snapshot, flows: [flow('f1', ['ok', 'off'])] };
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 1, retried: 0, dlqPushed: 0 });
    expect(sent).toEqual(['ok']);
  });

  it.each([
    ['步骤流水线', () => flow('f2', ['bad', 'after']), ['bad']],
    ['Agent', () => ({ ...flow('f2', []), targetKind: 'agent', llmAgentId: 'a' }), []],
  ])('达到频率上限的流程不重试: %s', async (_name, limited, expected) => {
    h.settings = { webhookFlowAsync: true, botActionsPerMinutePerUser: 1, aiRequestsPerMinutePerUser: 1 };
    (h.snapshot as { flows: unknown[] }).flows = [limited()];
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 1, retried: 0, dlqPushed: 0 });
    expect(sent).toEqual(expected);
  });

  it('延时重试到期后只执行一次', async () => {
    h.settings = { webhookFlowAsync: true, flowWorkerRetryDelayMs: 1000 };
    failing.add('bad');
    await deliver(updateId);
    expect(await runWorker()).toMatchObject({ processed: 1, retried: 1 });
    failing.clear();
    expect(await runWorker()).toMatchObject({ processed: 0 });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    expect(await runWorker()).toMatchObject({ promotedRetries: 1, processed: 1, retried: 0 });
    expect(await runWorker()).toMatchObject({ promotedRetries: 0, processed: 0 });
    expect(sent).toEqual(['ok', 'bad', 'after']);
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

describe('回复和聊天记录', () => {
  beforeEach(() => useBackend('memory'));

  it('固定回复写进聊天记录，发送失败的不写', async () => {
    failing.add('bad');
    await deliver(updateId);
    expect(h.history).toEqual([{ role: 'user', text: 'hi' }, { role: 'bot', text: 'ok' }]);
  });

  it.each([
    ['有回答时回复对方，只记一次', '你好', ['你好']],
    ['没有回答时不发送', '', []],
  ])('流程绑定 Agent：%s', async (_name, content, expected) => {
    h.agent = { vendorKind: 'openai', apiKey: 'k', defaultModel: 'm', extra: {}, memoryMode: 'sliding_window', memoryWindowTurns: 5 };
    const registry = await import('@/llm/registry');
    vi.spyOn(registry, 'getLlmAdapter').mockReturnValue({ chat: async () => ({ content, raw: {} }) } as never);
    (h.snapshot as { flows: unknown[] }).flows = [{ ...flow('f', []), targetKind: 'agent', llmAgentId: 'a' }];
    await deliver(updateId);
    expect(sent).toEqual(expected);
    expect(h.history.filter((m) => m.role === 'bot').map((m) => m.text)).toEqual(expected);
  });
});

describe('Upstash', () => {
  it('占用已写入但响应丢失时，首次投递仍会处理', async () => {
    useBackend('upstash');
    upstash.dropNextResponseTo('set');
    expect((await deliver(updateId)).status).toBe(200);
    expect(sent).toEqual(['ok', 'bad', 'after']);
  });
});

it.each(['memory', 'upstash'])('运行日志里没有对方的编号、名字和说的话（%s）', async (backend) => {
  useBackend(backend);
  (h.snapshot.jobs as ReturnType<typeof job>[])[0].steps = [
    { id: 'log', type: 'log', name: 'log', order: 0, config: { message: '收到 ${event.rawContent}' } },
    { id: 'who', type: 'get_user_info', name: 'who', order: 1, config: { saveAs: 'who' } },
    { id: 'parse', type: 'parse_json', name: 'parse', order: 2, config: { source: '${event.rawContent}', saveAs: 'x' } },
  ] as never;
  await webhook(
    new NextRequest('http://x/api/webhook/telegram/b', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: updateId,
        message: { message_id: 5, date: 1, chat: { id: 7788990011, type: 'private' }, from: { id: 7788990011, first_name: 'SecretName' }, text: '我的秘密' },
      }),
    }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'b' }) },
  );
  const calls = (['log', 'info', 'debug', 'warn', 'error'] as const).flatMap((m) => vi.mocked(console[m]).mock.calls);
  const logged = calls.map((args) => args.map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join(' ')).join('\n');
  expect(logged).toContain(`update:${updateId}`);
  expect(logged).toContain('[Flow Log]');
  expect(logged).toContain('[get_user_info]');
  expect(logged).toContain('invalid JSON');
  for (const hidden of ['7788990011', 'SecretName', '我的秘密']) expect(logged).not.toContain(hidden);
});
