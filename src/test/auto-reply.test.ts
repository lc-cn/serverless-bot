import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotEvent } from '@/types';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-quick-'));
const member = SYSTEM_ROLES.MEMBER.permissions;
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));
const safeFetch = vi.hoisted(() => vi.fn());
const merging = vi.hoisted(() => vi.fn(async (_: BotEvent) => false));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));
// 合并连发消息的等待另外测试（reply-reliability）
vi.mock('@/lib/chat/quick-messages', () => ({ isAnsweredWithLater: merging }));

let data: typeof import('@/lib/persistence/data');
let start: (body: { botId: string; [key: string]: unknown }) => Promise<{ status: number; body: any }>;
let change: (botId: string, flowId: string, body: object | null) => Promise<{ status: number; body: any }>;
let replies: (botId: string) => Promise<any[]>;
let sandbox: typeof import('@/lib/sandbox/run-chat-pipeline').runSandboxChatPipeline;

const bot = (id: string, ownerId: string) => ({
  id, platform: 'telegram', name: `bot-${id}`, enabled: true, config: { accessToken: 't' }, ownerId, createdAt: 1, updatedAt: 1,
});
const answer = (content: string) => () => Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
const connection = { vendorKind: 'openai', vendorName: 'OpenAI', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' };
const text = (value = '你好呀') => ({ kind: 'text', texts: [value] });

async function counts(owner: string) {
  const [flows, triggers, jobs, agents, models, profiles] = await Promise.all([
    data.listFlowsForUser(owner),
    data.listTriggersForUser(owner),
    // 列表里还有系统预置的流水线
    data.listJobsForUser(owner).then((jobs) => jobs.filter((j) => j.ownerId === owner)),
    data.getLlmAgentsByOwner(owner),
    data.getLlmVendorModelsByOwner(owner),
    data.getLlmVendorProfilesByOwner(owner),
  ]);
  return [flows, triggers, jobs, agents, models, profiles].map((x) => x.length);
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace', 'heidi']) {
    await db.execute(
      'INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01'],
    );
    await data.saveBot(bot(`${id}-1`, id));
    await data.saveBot(bot(`${id}-2`, id));
  }
  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxFlowsPerUser: 2 });
  sandbox = (await import('@/lib/sandbox/run-chat-pipeline')).runSandboxChatPipeline;
  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  const { PATCH, DELETE } = await import('@/app/api/bots/[bot_id]/replies/[flow_id]/route');
  change = async (botId, flowId, body) => {
    const req = new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) });
    const res = await (body ? PATCH : DELETE)(req, { params: Promise.resolve({ bot_id: botId, flow_id: flowId }) });
    return { status: res.status, body: await res.json() };
  };
  const { listAutoReplies } = await import('@/lib/bots/auto-reply');
  replies = async (botId) => listAutoReplies((await data.getBot(botId))!);
  start = async ({ botId, ...body }) => {
    const res = await POST(new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) }), {
      params: Promise.resolve({ bot_id: botId }),
    });
    return { status: res.status, body: await res.json() };
  };
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  state.user = { id: 'alice', permissions: member };
  safeFetch.mockReset();
});

it('固定内容：只回复选中的机器人，关键词排在回复所有消息前面', async () => {
  expect((await start({ botId: 'alice-1', reply: text('都回') })).status).toBe(200);
  expect((await start({ botId: 'alice-1', words: ['价格'], reply: text('99 元') })).status).toBe(200);

  const say = async (content: string, botId?: string) =>
    (await sandbox({ userId: 'alice', text: content, botId })).outbound.map((o) => o.text);
  expect(await say('你好', 'alice-1')).toEqual(['都回']);
  expect(await say('问下价格', 'alice-1')).toEqual(['99 元']);
  expect(await say('你好', 'alice-2')).toEqual([]);
  expect(await say('你好')).toEqual([]);
});

it('已经有流程回复所有消息时说明原因，换一个机器人可以', async () => {
  const again = await start({ botId: 'alice-1', reply: text() });
  expect(again.status).toBe(409);
  expect(again.body.error).toContain('bot-alice-1');
});

it('超过数量上限时不留下触发器和步骤', async () => {
  const before = await counts('alice');
  expect((await start({ botId: 'alice-2', reply: text() })).status).toBe(403);
  expect(await counts('alice')).toEqual(before);
});

it('AI 回答：先试模型，再一次建好', async () => {
  state.user = { id: 'bob', permissions: member };
  safeFetch.mockImplementation(answer('OK'));
  const { status } = await start({ botId: 'bob-1', reply: { kind: 'ai', prompt: '简短', connection } });
  expect(status).toBe(200);
  expect(await counts('bob')).toEqual([1, 1, 0, 1, 1, 1]);

  safeFetch.mockImplementation(answer('我是 AI'));
  const { outbound } = await sandbox({ userId: 'bob', text: '你好', botId: 'bob-1' });
  expect(outbound.map((o) => o.text)).toEqual(['我是 AI']);

  // 第二次选已有的模型，不再新建
  const [model] = await data.getLlmVendorModelsByOwner('bob');
  expect((await start({ botId: 'bob-2', reply: { kind: 'ai', modelId: model.id } })).status).toBe(200);
  expect(await counts('bob')).toEqual([2, 2, 0, 2, 1, 1]);
});

it('等着看有没有下一句时，机器人刚答完的前一句也要告诉模型', async () => {
  const { getChatStore } = await import('@/lib/persistence');
  const { resolveChatMemoryPeer } = await import('@/lib/chat/chat-memory-peer');
  merging.mockImplementationOnce(async (event) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const peer = resolveChatMemoryPeer(event)!;
    await getChatStore().appendMessage({ ...peer, message: { id: 'late', role: 'bot', text: '刚答完的', timestamp: Date.now() }, cap: 100 });
    return false;
  });
  safeFetch.mockImplementation(answer('好'));
  await sandbox({ userId: 'bob', text: '还有呢', botId: 'bob-1' });
  expect(JSON.stringify(safeFetch.mock.calls.at(-1))).toContain('刚答完的');
});

it('AI 回答：模型不通时不保存任何内容，超过上限时全部撤销', async () => {
  state.user = { id: 'carol', permissions: member };
  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'bad key' } }, { status: 401 }));
  const failed = await start({ botId: 'carol-1', reply: { kind: 'ai', connection } });
  expect(failed.status).toBe(400);
  expect(failed.body.error).toContain('bad key');
  expect(await counts('carol')).toEqual([0, 0, 0, 0, 0, 0]);

  await start({ botId: 'carol-1', words: ['a'], reply: text() });
  await start({ botId: 'carol-1', words: ['b'], reply: text() });
  safeFetch.mockImplementation(answer('OK'));
  expect((await start({ botId: 'carol-1', reply: { kind: 'ai', connection } })).status).toBe(403);
  expect(await counts('carol')).toEqual([2, 2, 2, 0, 0, 0]);
});

it('不能用别人的机器人和模型，只读用户不能设置', async () => {
  state.user = { id: 'dave', permissions: member };
  expect((await start({ botId: 'alice-1', reply: text() })).status).toBe(403);
  const [bobs] = await data.getLlmVendorModelsByOwner('bob');
  expect((await start({ botId: 'dave-1', reply: { kind: 'ai', modelId: bobs.id } })).status).toBe(400);
  expect((await start({ botId: 'dave-1', reply: { kind: 'ai' } })).status).toBe(400);
  state.user = { id: 'dave', permissions: SYSTEM_ROLES.VIEWER.permissions };
  expect((await start({ botId: 'dave-1', reply: text() })).status).toBe(403);
  expect(await counts('dave')).toEqual([0, 0, 0, 0, 0, 0]);
});

it('不影响已有的流程，名称过长时截短', async () => {
  state.user = { id: 'erin', permissions: member };
  const add = (over: Parameters<typeof buildRecords>[0], halt = true) => {
    const { trigger, job, flow } = buildRecords(over);
    return Promise.all([data.saveTrigger(trigger), data.saveJob(job!)]).then(() =>
      data.saveFlow({ ...flow, haltLowerPriorityAfterMatch: halt }),
    );
  };
  const { buildRecords } = await import('@/lib/bots/auto-reply');
  const own = (id: string) => ({ bot: bot(id, 'erin'), userId: 'erin', name: 'x', agentId: null });
  const say = async (content: string, botId: string) =>
    (await sandbox({ userId: 'erin', text: content, botId })).outbound.map((o) => o.text);

  // 控制台新建的流程默认优先级 100
  await add({ ...own('erin-1'), words: ['/f1'], texts: ['旧流程'], priority: 100 });
  expect((await start({ botId: 'erin-1', reply: text('都回') })).status).toBe(200);
  expect(await say('/f1', 'erin-1')).toEqual(['旧流程']);
  expect(await say('你好', 'erin-1')).toEqual(['都回']);

  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxFlowsPerUser: 0 });
  await add({ ...own('erin-2'), words: [], texts: ['拦下'], priority: 10 });
  const long = '长'.repeat(200);
  expect((await start({ botId: 'erin-2', words: [long], reply: text('关键词') })).status).toBe(200);
  expect(await say(long, 'erin-2')).toEqual(['关键词']);
  const names = (await data.listFlowsForUser('erin')).map((f) => f.name.length);
  expect(Math.max(...names)).toBe(200);
});

it('运行记录写明哪个流程处理了消息', async () => {
  const { appendEventLog } = await import('@/lib/kv/kv-logs');
  const { getRunLog } = await import('@/lib/kv/run-log');
  const [flow] = await data.listFlowsForUser('alice');
  await appendEventLog('telegram', 'alice-1', {
    id: 'e1', type: 'message', platform: 'telegram', botId: 'alice-1', timestamp: 5, sender: { userId: 'u' },
    summary: {
      text: 'hi',
      flowResults: [
        { flowId: flow.id, matched: true, executed: true, duration: 3, error: 'boom' },
        { flowId: 'x', matched: false, executed: false, duration: 1 },
      ],
    },
  });
  const [entry] = await getRunLog([bot('alice-1', 'alice')], 10);
  expect(entry).toMatchObject({ text: 'hi', sender: 'u', runs: [{ name: flow.name, error: 'boom' }] });
  expect(entry.runs).toHaveLength(1);
});

it('在机器人页面改关键词、内容、停用和删除', async () => {
  state.user = { id: 'frank', permissions: member };
  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS });
  const say = async (content: string) =>
    (await sandbox({ userId: 'frank', text: content, botId: 'frank-1' })).outbound.map((o) => o.text);
  await start({ botId: 'frank-1', words: ['价格'], reply: text('99 元') });
  await start({ botId: 'frank-1', reply: text('都回') });
  const [keyword, all] = await replies('frank-1');
  expect([keyword, all]).toMatchObject([{ kind: 'text', words: ['价格'], texts: ['99 元'] }, { words: [], texts: ['都回'] }]);
  expect(await replies('frank-2')).toEqual([]);

  expect((await change('frank-1', keyword.id, { words: ['多少钱'], texts: ['88 元'] })).status).toBe(200);
  expect(await say('多少钱')).toEqual(['88 元']);
  expect(await say('价格')).toEqual(['都回']);
  expect((await replies('frank-1'))[0].name).toContain('多少钱');

  // 已经有一条回复所有消息
  expect((await change('frank-1', keyword.id, { words: [] })).status).toBe(409);
  // 改成关键词后要排到前面
  expect((await change('frank-1', all.id, { words: ['地址'] })).status).toBe(200);
  expect((await change('frank-1', keyword.id, { words: [] })).status).toBe(200);
  expect(await say('地址')).toEqual(['都回']);
  expect(await say('随便')).toEqual(['88 元']);

  expect((await change('frank-1', all.id, { enabled: false })).status).toBe(200);
  expect(await say('地址')).toEqual(['88 元']);

  // 别人的机器人和流程都不能动
  state.user = { id: 'dave', permissions: member };
  expect((await change('frank-1', all.id, null)).status).toBe(403);
  expect((await change('dave-1', all.id, null)).status).toBe(404);
  state.user = { id: 'frank', permissions: SYSTEM_ROLES.VIEWER.permissions };
  expect((await change('frank-1', all.id, { texts: ['x'] })).status).toBe(403);

  state.user = { id: 'frank', permissions: member };
  await change('frank-1', all.id, null);
  await change('frank-1', keyword.id, null);
  expect(await counts('frank')).toEqual([0, 0, 0, 0, 0, 0]);
});

it('共用的 Agent 不能在这里改，也不会被一起删掉', async () => {
  state.user = { id: 'frank', permissions: member };
  safeFetch.mockImplementation(answer('OK'));
  await start({ botId: 'frank-1', reply: { kind: 'ai', prompt: '一', connection } });
  const [ai] = await replies('frank-1');
  expect(ai).toMatchObject({ kind: 'ai', prompt: '一', shared: false });
  expect((await change('frank-1', ai.id, { prompt: '二' })).status).toBe(200);
  const [flow] = await data.listFlowsForUser('frank');
  expect((await data.getLlmAgentForOwner(flow.llmAgentId!, 'frank'))?.presetSystemPrompt).toBe('二');

  await data.saveFlow({ ...flow, id: 'other', enabled: false, triggerIds: [] });
  expect((await replies('frank-1'))[0].shared).toBe(true);
  expect((await change('frank-1', ai.id, { prompt: '三' })).status).toBe(400);
  await change('frank-1', ai.id, null);
  expect(await data.getLlmAgentForOwner(flow.llmAgentId!, 'frank')).not.toBeNull();
  await data.deleteFlow('other', 'frank');

  // 工具的步骤里用到的也算共用
  await start({ botId: 'frank-1', reply: { kind: 'ai', connection } });
  const [second] = await replies('frank-1');
  const agentId = second.agentId;
  await data.saveLlmTool('frank', {
    name: '问一下',
    definitionJson: '{}',
    steps: [{ id: 's', type: 'llm_agent', name: 'x', order: 0, config: { agentId } }],
  });
  expect((await replies('frank-1'))[0].shared).toBe(true);
  await change('frank-1', second.id, null);
  expect(await data.getLlmAgentForOwner(agentId, 'frank')).not.toBeNull();

  // 自己建的 Agent 留着
  await start({ botId: 'frank-1', reply: { kind: 'ai', connection } });
  const [third] = await replies('frank-1');
  const agent = (await data.getLlmAgentForOwner(third.agentId, 'frank'))!;
  await data.saveLlmAgent('frank', { ...agent, name: '我的客服', extraJson: null });
  await change('frank-1', third.id, null);
  expect(await data.getLlmAgentForOwner(third.agentId, 'frank')).not.toBeNull();
});

it('真实消息：欢迎语、出错回复和提醒、人工接手、群里只在被 @ 时回复', async () => {
  state.user = { id: 'grace', permissions: member };
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const { getLastFailure } = await import('@/lib/bots/failure-alert');
  const settings = await import('@/lib/bots/bot-settings');
  const tg = new TelegramBot({ ...bot('grace-1', 'grace'), config: { accessToken: '42:abc' } });
  const sent: string[] = [];
  vi.spyOn(tg, 'sendMessage').mockImplementation(async (_to, message) => {
    sent.push(message.map((m) => m.data.text).join(''));
    return { success: true };
  });
  vi.spyOn(tg, 'getMe').mockResolvedValue({ name: 'Demo', username: 'Demo_Bot', canConnect: false });
  let n = 0;
  const receive = async (message: object, willRetry = false, replied = false) => {
    sent.length = 0;
    n++;
    const update = {
      update_id: n,
      message: { message_id: n, date: 1, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...message },
    };
    const event = (await new TelegramAdapter().parseEvent('grace-1', update, {}))!;
    await runWebhookFlowPipeline({ platform: 'telegram', botId: 'grace-1', event, bot: tg, traceId: 't', willRetry, replied });
    return [...sent];
  };

  safeFetch.mockImplementation(answer('AI 答'));
  await start({ botId: 'grace-1', reply: { kind: 'ai', connection } });
  // 第一次用 AI 时会填好出错时的回复
  const initial = await settings.getBotSettings('grace-1');
  expect(initial.failureReply).not.toBe('');
  await settings.saveBotSettings('grace-1', { ...initial, welcome: '欢迎', groupMentionOnly: true });

  expect(await receive({ text: '/start' })).toEqual(['欢迎']);
  expect(await receive({ text: '你好' })).toEqual(['AI 答']);

  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'no quota' } }, { status: 429 }));
  expect(await receive({ text: '你好' }, true)).toEqual([]);
  expect(await getLastFailure('grace-1')).toBeNull();
  expect(await receive({ text: '你好' })).toEqual([initial.failureReply]);
  expect((await getLastFailure('grace-1'))?.error).toContain('no quota');
  safeFetch.mockImplementation(answer('AI 答'));
  await receive({ text: '你好' });
  expect(await getLastFailure('grace-1')).toBeNull();

  // 欢迎语没发出去算出错，发出去后清除
  const send = vi.mocked(tg.sendMessage);
  send.mockResolvedValueOnce({ success: false, error: 'timeout' });
  expect(await receive({ text: '/start' })).toEqual([]);
  expect((await getLastFailure('grace-1'))?.error).toBe('timeout');
  expect(await receive({ text: '/start' })).toEqual(['欢迎']);
  expect(await getLastFailure('grace-1')).toBeNull();

  const peer = { peerType: 'contact', peerId: '7' } as const;
  await settings.pauseChat('grace-1', peer, Date.now() + 60_000);
  expect(await receive({ text: '在吗' })).toEqual([]);
  expect(await receive({ text: '在吗', from: { id: 8 }, chat: { id: 8, type: 'private' } })).toEqual(['AI 答']);
  await settings.pauseChat('grace-1', peer, Date.now() - 1);
  expect(await receive({ text: '在吗' })).toEqual(['AI 答']);

  const group = { chat: { id: -1, type: 'group' } };
  const entity = (type: string, length: number) => ({ entities: [{ type, offset: 0, length }] });
  expect(await receive({ ...group, text: '大家好' })).toEqual([]);
  expect(await receive({ ...group, text: '@other_bot 你好', ...entity('mention', 10) })).toEqual([]);
  expect(await receive({ ...group, text: '@demo_bot 你好', ...entity('mention', 9) })).toEqual(['AI 答']);
  expect(await receive({ ...group, text: '好的', reply_to_message: { message_id: 1, from: { id: 42 } } })).toEqual(['AI 答']);

  // 发给主人的通知不算回复了对方；之前几次执行里回复过就不再道歉
  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'no quota' } }, { status: 429 }));
  const now = Date.now();
  const [flow] = await data.listFlowsForUser('grace');
  const base = { ownerId: 'grace', enabled: true, createdAt: now, updatedAt: now };
  await data.saveJob({
    ...base,
    id: 'notify',
    name: '通知主人',
    steps: [
      {
        id: 'notify-step',
        type: 'send_message',
        name: '通知',
        order: 0,
        config: { messageType: 'text', content: '有人找', target: { type: 'private', id: '999' } },
      },
    ],
  });
  await data.saveFlow({
    ...flow, ...base, id: 'notify-flow', name: '通知', priority: 1, targetKind: 'job', llmAgentId: null,
    jobIds: ['notify'], haltLowerPriorityAfterMatch: false,
  });
  expect(await receive({ text: '你好' })).toEqual(['有人找', initial.failureReply]);
  expect(await receive({ text: '你好' }, false, true)).toEqual(['有人找']);
}, 20_000);

it('AI 按资料回答，每个人每天的次数有上限，统计收发数量', async () => {
  state.user = { id: 'heidi', permissions: member };
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const { getRunLog } = await import('@/lib/kv/run-log');
  const settings = await import('@/lib/bots/bot-settings');
  const documents = await import('@/app/api/bots/[bot_id]/documents/route');
  const document = await import('@/app/api/bots/[bot_id]/documents/[document_id]/route');
  const { GET: getStats } = await import('@/app/api/bots/[bot_id]/stats/route');

  const request = (body?: object) =>
    new NextRequest('http://test.local/api', body ? { method: 'POST', body: JSON.stringify(body) } : {});
  const params = { params: Promise.resolve({ bot_id: 'heidi-1' }) };
  const list = async () => (await (await documents.GET(request(), params)).json()).documents;
  const one = (document_id: string) => ({ params: Promise.resolve({ bot_id: 'heidi-1', document_id }) });

  expect((await documents.POST(request({ name: '常见问题', content: '' }), params)).status).toBe(400);
  expect((await documents.POST(request({ name: '常见问题', content: '多久发货？\n付款后一天' }), params)).status).toBe(200);
  const [faq] = await list();
  expect((await document.PUT(request({ name: '常见问题', content: '多久发货？\n付款后 ${sys.date} 两天' }), one(faq.id))).status).toBe(200);
  // 总字数上限
  const long = 'x'.repeat(99_990);
  expect((await documents.POST(request({ name: 'a', content: long }), params)).status).toBe(200);
  expect((await documents.POST(request({ name: 'b', content: long }), params)).status).toBe(403);
  const extra = (await list()).find((d: { name: string }) => d.name === 'a');
  expect((await document.DELETE(request(), one(extra.id))).status).toBe(200);

  // 别人看不到也改不了；用自己的机器人也拿不到别人的资料
  state.user = { id: 'dave', permissions: member };
  expect((await documents.GET(request(), params)).status).toBe(403);
  expect((await document.GET(request(), one(faq.id))).status).toBe(403);
  expect((await getStats(request(), params)).status).toBe(403);
  const mine = { params: Promise.resolve({ bot_id: 'dave-1', document_id: faq.id }) };
  expect((await document.GET(request(), mine)).status).toBe(404);
  state.user = { id: 'heidi', permissions: member };

  safeFetch.mockImplementation(answer('OK'));
  expect((await start({ botId: 'heidi-1', reply: { kind: 'ai', prompt: '你是客服', connection } })).status).toBe(200);
  await settings.saveBotSettings('heidi-1', { ...settings.DEFAULT_BOT_SETTINGS, aiDailyLimit: 1, aiLimitReply: '明天再来' });
  const tg = new TelegramBot({ ...bot('heidi-1', 'heidi'), config: { accessToken: '43:abc' } });
  const sent: string[] = [];
  vi.spyOn(tg, 'sendMessage').mockImplementation(async (_to, message) => {
    sent.push(message.map((m) => m.data.text).join(''));
    return { success: true };
  });
  let n = 0;
  const receive = async (content: string, from = 7, sameEvent = false) => {
    sent.length = 0;
    if (!sameEvent) n++;
    const update = {
      update_id: n,
      message: { message_id: n, date: 1, from: { id: from }, chat: { id: from, type: 'private' }, text: content },
    };
    const event = (await new TelegramAdapter().parseEvent('heidi-1', update, {}))!;
    await runWebhookFlowPipeline({ platform: 'telegram', botId: 'heidi-1', event, bot: tg, traceId: 't' });
    return [...sent];
  };

  safeFetch.mockReset().mockImplementation(answer('两天内'));
  expect(await receive('多久发货')).toEqual(['两天内']);
  const { messages } = JSON.parse(safeFetch.mock.calls[0][1].body);
  expect(messages[0].role).toBe('system');
  expect(messages[0].content).toContain('你是客服');
  // 资料里的 ${} 原样保留，不当成变量
  expect(messages[0].content).toContain('付款后 ${sys.date} 两天');

  // 同一条消息重试不多算一次
  expect(await receive('多久发货', 7, true)).toEqual(['两天内']);
  expect(await receive('还有呢')).toEqual(['明天再来']);
  expect(await receive('多久发货', 8)).toEqual(['两天内']);

  const [, limited] = await getRunLog([bot('heidi-1', 'heidi')], 10);
  expect(limited).toMatchObject({ handledBy: 'limited', runs: [] });
  const stats = await (await getStats(request(), params)).json();
  expect(stats.chatters).toEqual({ active: 2, new: 2 });
  const total = (key: string) => stats.slots.reduce((sum: number, h: Record<string, number>) => sum + h[key], 0);
  expect(['received', 'replied', 'ai', 'failed'].map(total)).toEqual([4, 3, 3, 0]);

  // 主人调高上限后当天就能继续问；被拒绝的不累加
  expect(await receive('还有呢')).toEqual(['明天再来']);
  const base = { ...(await settings.getBotSettings('heidi-1')) };
  await settings.saveBotSettings('heidi-1', { ...base, aiDailyLimit: 2 });
  expect(await receive('还有呢')).toEqual(['两天内']);

  // 次数用完的、AI 看出要找真人的，都等主人回；对方看不到标记
  safeFetch.mockImplementation(answer('好的，帮你转告。\n[[NO_ANSWER: HUMAN]]'));
  expect(await receive('帮我找个人来', 9)).toEqual(['好的，帮你转告。']);
  safeFetch.mockImplementation(answer('两天内'));
  const waiting = await (await import('@/lib/chat/waiting')).listWaiting('heidi-1');
  expect(waiting.get('contact:9')).toMatchObject({ reason: 'human' });
  expect(waiting.get('contact:7')).toMatchObject({ reason: 'unsure' });

  // 次数用完不会盖住另一个流程的真实错误
  const { getLastFailure } = await import('@/lib/bots/failure-alert');
  const [flow] = await data.listFlowsForUser('heidi');
  const common = { ownerId: 'heidi', enabled: true, createdAt: 1, updatedAt: 1 };
  await data.saveJob({
    ...common,
    id: 'broken',
    name: '坏的',
    steps: [{ id: 'broken-step', type: 'send_message', name: '坏的', order: 0, config: { target: { type: 'nope' } } }],
  });
  await data.saveFlow({
    ...flow, ...common, id: 'broken-flow', name: '坏的', priority: 1, targetKind: 'job', llmAgentId: null,
    jobIds: ['broken'], haltLowerPriorityAfterMatch: false,
  });
  expect(await receive('还有呢')).toEqual(['明天再来']);
  expect((await getLastFailure('heidi-1'))?.flowId).toBe('broken-flow');
});
