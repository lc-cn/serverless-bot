import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Bot } from '@/core/bot';
import en from '@/messages/en.json';
import zh from '@/messages/zh-CN.json';
import type { BotEvent, Job } from '@/types';
import { SYSTEM_ROLES } from '@/types/auth';

const member = SYSTEM_ROLES.MEMBER.permissions;

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-limits-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
// Telegram 接口：核对 Token、设置接收地址都成功
vi.mock('@/lib/http/outbound-fetch', () => ({
  outboundFetch: async () => Response.json({ ok: true, result: { first_name: 'b', url: '' } }),
}));
// 不连真的平台
vi.mock('@/lib/http/platform-fetch', async (original) => ({ ...(await original<object>()), platformFetch: async () => Promise.reject(new TypeError('fetch failed')) }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
const safeFetch = vi.hoisted(() => vi.fn(async () => new Response('ok')));
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));
const mcp = vi.hoisted(() => ({
  invokeMcpTool: vi.fn(async () => 'ok'),
  listMcpToolsOpenAiStyle: vi.fn(async (cfg: { id: string }) => ({
    tools: [{ type: 'function', function: { name: 'f' } }],
    router: { f: { serverId: cfg.id, toolName: 'f' } },
  })),
}));
vi.mock('@/lib/mcp/client-runtime', () => mcp);

let data: typeof import('@/lib/persistence/data');
let create: (kind: string, body?: object) => Promise<{ status: number; body: any }>;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob', 'carol', 'admin', 'erin']) {
    await db.execute(
      'INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']
    );
  }
  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({
    ...DEFAULT_PLATFORM_SETTINGS,
    maxBotsPerUser: 2,
    maxFlowsPerUser: 2,
    maxTriggersPerUser: 2,
    maxJobsPerUser: 2,
    maxScheduledTasksPerUser: 2,
    callApiPerMinutePerUser: 3,
    botActionsPerMinutePerUser: 3,
    aiRequestsPerMinutePerUser: 3,
  });
  const routes: Record<string, { POST: unknown }> = {
    bots: await import('@/app/api/adapters/[platform]/bots/route'),
    flows: await import('@/app/api/flows/route'),
    triggers: await import('@/app/api/triggers/route'),
    jobs: await import('@/app/api/jobs/route'),
    scheduled_tasks: await import('@/app/api/scheduled-tasks/route'),
  };
  // 流程必须关联一条步骤流水线，用没有归属的，不占用户的数量
  await data.saveJob({ id: 'shared', name: 's', enabled: true, steps: [], ownerId: null, createdAt: 0, updatedAt: 0 });
  let made = 0;
  create = async (kind, body = { name: 'x', jobIds: ['shared'], config: { accessToken: `${++made}:t` } }) => {
    const req = new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) });
    const ctx = { params: Promise.resolve({ platform: 'telegram' }) };
    const res = await (routes[kind].POST as (r: NextRequest, c: object) => Promise<Response>)(req, ctx);
    return { status: res.status, body: await res.json() };
  };
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  state.user = { id: 'alice', permissions: member };
  // 次数按自然分钟计算，固定时间，避免测试跨过整分钟
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(['bots', 'flows', 'triggers', 'jobs'] as const)('%s 到上限后不能再创建', async (kind) => {
  expect((await create(kind)).status).toBe(200);
  expect((await create(kind)).status).toBe(200);
  const third = await create(kind);
  expect(third.status).toBe(403);
  expect(third.body.error).toContain('2');
  expect(await data.countOwned(kind, 'alice')).toBe(2);
});

it('同时创建也不会超过上限，别人的数量不受影响', async () => {
  state.user = { id: 'bob', permissions: member };
  await Promise.all(Array.from({ length: 10 }, () => create('flows')));
  expect(await data.countOwned('flows', 'bob')).toBeLessThanOrEqual(2);
  await create('flows');
  await create('flows');
  expect(await data.countOwned('flows', 'bob')).toBe(2);
  expect(await data.countOwned('flows', 'alice')).toBe(2);
});

it('同一个 Telegram 机器人再添加一次，打开原来那个，不多出一个', async () => {
  state.user = { id: 'bob', permissions: member };
  const { POST } = await import('@/app/api/adapters/[platform]/bots/route');
  const add = async (accessToken: string) => (await POST(new NextRequest('http://x/', { method: 'POST', body: JSON.stringify({ name: '再来', config: { accessToken } }) }), { params: Promise.resolve({ platform: 'telegram' }) })).json();
  const first = await add('7777:old');
  const again = await add('7777:new');
  expect(again).toMatchObject({ existed: true, bot: { id: first.bot.id, name: first.bot.name } });
  expect((await data.getBot(first.bot.id))!.config.accessToken).toBe('7777:new');
  expect(await data.countOwned('bots', 'bob')).toBe(1);
  await data.deleteBot(first.bot.id);
});

it('公众号、QQ 再添加一次也是原来那个；没填的密钥不动，停着的还停着', async () => {
  state.user = { id: 'bob', permissions: member };
  const { POST } = await import('@/app/api/adapters/[platform]/bots/route');
  const add = async (platform: string, config: object) => (await POST(new NextRequest('http://x/', { method: 'POST', body: JSON.stringify({ name: '号', config }) }), { params: Promise.resolve({ platform }) })).json();
  const stored = async (id: string) => (await data.getBot(id))!;

  const wx = (await add('wechat_mp', { appId: 'wx1', appSecret: 's1' })).bot.id;
  const { token } = (await stored(wx)).config;
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  await data.updateBot({ ...(await stored(wx)), enabled: false });
  expect(await add('wechat_mp', { appId: ' wx1 ', appSecret: 's2' })).toMatchObject({ existed: true, bot: { id: wx } });
  expect(await stored(wx)).toMatchObject({ enabled: false, config: { appSecret: 's2', token } });
  await add('wechat_mp', { appId: 'wx1', appSecret: 's2', token: 'mine', encodingAESKey: 'k' });
  expect((await stored(wx)).config).toMatchObject({ token: 'mine', encodingAESKey: 'k' });
  await data.deleteBot(wx);

  // 换个人，免得碰到每分钟几次的限制
  state.user = { id: 'carol', permissions: member };
  const qq = (await add('qq', { appId: '102', appSecret: 'a' })).bot.id;
  expect(await add('qq', { appId: '102', appSecret: 'b' })).toMatchObject({ existed: true, bot: { id: qq } });
  expect((await stored(qq)).config.appSecret).toBe('b');
  await data.deleteBot(qq);
});

it('定时任务到上限后不能再创建', async () => {
  const [bot] = await data.getBots('alice');
  const [job] = await data.listJobsForUser('alice');
  const body = { name: 't', cronExpr: '* * * * *', jobId: job.id, botId: bot.id };
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await create('scheduled_tasks', body)).status);
  expect(statuses).toEqual([200, 200, 403]);
  expect(await data.countOwned('scheduled_tasks', 'alice')).toBe(2);
});

it('能修改平台设置的管理员不受数量限制', async () => {
  state.user = { id: 'admin', permissions: SYSTEM_ROLES.SUPER_ADMIN.permissions };
  for (let i = 0; i < 4; i++) expect((await create('jobs')).status).toBe(200);
});

it('call_api 按机器人归属的用户限制频率，超过后不发请求', async () => {
  const { flowProcessor } = await import('@/core');
  const step = { id: 's', type: 'call_api', name: 's', order: 0, config: { url: 'https://example.com/' } };
  const job = { id: 'j', name: 'j', enabled: true, steps: [step], createdAt: 0, updatedAt: 0 } as unknown as Job;
  const run = async (ownerId: string) => {
    const event = { id: 'e', type: 'notice', platform: 't', botId: 'b', timestamp: 0 } as unknown as BotEvent;
    const result = await flowProcessor.runStandaloneJob(job, { id: 'b', ownerId } as unknown as Bot, event);
    return result.steps[0];
  };
  const results = await Promise.all(Array.from({ length: 5 }, () => run('alice')));
  expect(results.filter((r) => r.success)).toHaveLength(3);
  expect(safeFetch).toHaveBeenCalledTimes(3);
  expect((await run('alice')).error).toContain('call_api每分钟最多 3 次');
  expect((await run('bob')).success).toBe(true);
  vi.setSystemTime(Date.now() + 60_000);
  expect((await run('alice')).success).toBe(true);
});

it('机器人操作按用户限制频率，只写变量的步骤不计数', async () => {
  const { flowProcessor } = await import('@/core');
  const sendMessage = vi.fn(async () => ({ success: true }));
  const run = async (type: string, config: object) => {
    const step = { id: 's', type, name: 's', order: 0, config };
    const job = { id: 'j', name: 'j', enabled: true, steps: [step], createdAt: 0, updatedAt: 0 } as unknown as Job;
    const event = { id: 'e', type: 'notice', platform: 't', botId: 'b', timestamp: 0 } as unknown as BotEvent;
    const bot = { id: 'b', ownerId: 'dave', sendMessage } as unknown as Bot;
    return (await flowProcessor.runStandaloneJob(job, bot, event)).steps[0].success;
  };
  const send = () => run('send_message', { content: 'x', target: { type: 'private', id: '1' } });
  for (let i = 0; i < 5; i++) expect(await run('template_message', { content: 'x', saveAs: 'v' })).toBe(true);
  const results = await Promise.all(Array.from({ length: 5 }, send));
  expect(results.filter(Boolean)).toHaveLength(3);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it('连接 MCP 服务、大模型的每一轮和每次 MCP 调用都计数', async () => {
  const { savePlatformSettings, getPlatformSettings } = await import('@/lib/platform-settings');
  const registry = await import('@/llm/registry');
  const toolCall = { id: 'c', function: { name: 'f', arguments: '{}' } };
  const chat = vi.fn(async () => ({ content: '', raw: { choices: [{ message: { tool_calls: [toolCall] } }] } }));
  vi.spyOn(registry, 'getLlmAdapter').mockReturnValue({ chat } as never);

  const profile = await data.saveLlmVendorProfile('erin', {
    vendorKind: 'openai', name: 'p', apiBaseUrl: 'https://example.com', apiKey: 'k',
  } as never);
  const model = await data.saveLlmVendorModel('erin', { profileId: profile.id, modelId: 'm' } as never);
  const servers = await Promise.all(
    ['a', 'b'].map((name) => data.saveLlmMcpServer('erin', { name, url: 'https://example.com/mcp' } as never))
  );
  const agent = await data.saveLlmAgent('erin', {
    name: 'a', configuredModelId: model.id, mcpServerIds: servers.map((x) => x.id),
  } as never);

  const { flowProcessor } = await import('@/core');
  const step = { id: 's', type: 'llm_agent', name: 's', order: 0, config: { agentId: agent.id } };
  const job = { id: 'j', name: 'j', enabled: true, steps: [step], createdAt: 0, updatedAt: 0 } as unknown as Job;
  const event = { id: 'e', type: 'notice', platform: 't', botId: 'b', timestamp: 0 } as unknown as BotEvent;
  const run = () =>
    flowProcessor.runStandaloneJob(job, { id: 'b', ownerId: 'erin', startTyping: () => () => undefined } as unknown as Bot, event);
  const calls = () =>
    [mcp.listMcpToolsOpenAiStyle, chat, mcp.invokeMcpTool].map((fn) => fn.mock.calls.length);

  await savePlatformSettings({ ...(await getPlatformSettings()), aiRequestsPerMinutePerUser: 5 });
  const first = await run();
  expect(first).toMatchObject({ rateLimited: 'owner' });
  expect(first.error).toContain('每分钟最多 5 次');
  expect(calls()).toEqual([2, 2, 1]);

  // 次数用完后，MCP 服务也不再连接
  expect((await run()).rateLimited).toBe('owner');
  expect(calls()).toEqual([2, 2, 1]);
  vi.restoreAllMocks();
});

it('保存中途失败不留下数据', async () => {
  state.user = { id: 'carol', permissions: member };
  const bad = { name: 'x', steps: [{ type: 'log', config: {} }] };
  const twice = { name: 'x', jobIds: ['shared', 'shared'] };
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => (i % 2 ? create('jobs', bad) : create('flows', twice)))
  );
  expect(results.every((r) => r.status === 500)).toBe(true);
  expect(await data.countOwned('jobs', 'carol')).toBe(0);
  expect(await data.countOwned('flows', 'carol')).toBe(0);
});

it('修改已被删除的数据不会把它重新建出来', async () => {
  const base = { id: 'gone', name: 'g', enabled: true, ownerId: 'alice', createdAt: 0, updatedAt: 0 };
  const flow = { ...base, eventType: 'message', priority: 1, triggerIds: [], jobIds: ['shared'] };
  const trigger = {
    ...base,
    eventType: 'message',
    match: { type: 'always', pattern: '' },
    permission: { allowRoles: [], allowEnvironments: [] },
  };
  expect(await data.updateBot({ ...base, platform: 'telegram', config: {} })).toBe(false);
  expect(await data.updateFlow(flow as never)).toBe(false);
  expect(await data.updateTrigger(trigger as never)).toBe(false);
  expect(await data.updateJob({ ...base, steps: [] })).toBe(false);
  expect(await data.getBot('gone')).toBeNull();
  expect(await data.getJobForUser('gone', 'alice')).toBeNull();
});

it('更新能改到每一列，归属不一致时不生效', async () => {
  const [flow] = (await data.listFlowsForUser('alice', null)).filter((f) => f.ownerId === 'alice');
  const next = { ...flow, name: 'n2', priority: 7, enabled: false, haltLowerPriorityAfterMatch: true };
  expect(await data.updateFlow(next)).toBe(true);
  expect(await data.getFlowForUser(flow.id, 'alice')).toMatchObject({
    name: 'n2', priority: 7, enabled: false, haltLowerPriorityAfterMatch: true, jobIds: ['shared'],
  });
  expect(await data.updateFlow({ ...next, ownerId: 'bob' })).toBe(false);

  const [trigger] = (await data.listTriggersForUser('alice', null)).filter((t) => t.ownerId === 'alice');
  const permission = {
    allowRoles: ['admin'], allowEnvironments: ['group'], allowGroups: ['g1'], allowUsers: ['u1'],
    denyGroups: ['g2'], denyUsers: ['u2'],
  };
  const match = { type: 'exact', pattern: 'hi', ignoreCase: true };
  expect(await data.updateTrigger({ ...trigger, match, permission } as never)).toBe(true);
  expect(await data.getTriggerForUser(trigger.id, 'alice')).toMatchObject({ match, permission });
});

it('平台设置页的上限文案齐全', () => {
  for (const messages of [zh, en]) {
    expect(Object.keys(messages.PlatformSettingsPage)).toEqual(
      expect.arrayContaining([
        'limitsTitle', 'limitsDesc', 'maxBotsPerUser', 'maxFlowsPerUser', 'maxTriggersPerUser',
        'maxJobsPerUser', 'maxScheduledTasksPerUser', 'callApiPerMinutePerUser',
        'aiRequestsPerMinutePerUser', 'botActionsPerMinutePerUser',
      ])
    );
  }
});
