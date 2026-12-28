import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 用真实数据库和真实接口代码，验证两个普通账号互相读不到、改不了对方的数据 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-test-'));
const state = vi.hoisted(() => ({
  user: null as null | { id: string; permissions: string[] },
}));

vi.mock('@/lib/auth/next-auth', () => ({
  auth: async () => (state.user ? { user: state.user } : null),
}));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
// Telegram 接口：核对 Token、设置接收地址都成功
vi.mock('@/lib/http/outbound-fetch', () => ({
  outboundFetch: async () => Response.json({ ok: true, result: { first_name: 'b', url: '' } }),
}));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const member = SYSTEM_ROLES.MEMBER.permissions;
const alice = { id: 'alice', permissions: member };
const bob = { id: 'bob', permissions: member };
const admin = { id: 'admin', permissions: ['adapters:manage', 'bots:manage', 'flows:manage'] };

type Handler = (req: NextRequest, ctx: { params: Promise<any> }) => Promise<Response>;

async function call(handler: unknown, method: string, body?: unknown, params: object = {}) {
  const req = new NextRequest('http://test.local/api', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await (handler as Handler)(req, { params: Promise.resolve(params) });
  return { status: res.status, body: await res.json() };
}

let db: typeof import('@/lib/data-layer').db;
let data: typeof import('@/lib/persistence/data');
let bots: typeof import('@/app/api/adapters/[platform]/bots/route');
let bot: typeof import('@/app/api/adapters/[platform]/bots/[bot_id]/route');
let adapters: typeof import('@/app/api/adapters/route');
let adapter: typeof import('@/app/api/adapters/[platform]/route');
let tasks: typeof import('@/app/api/scheduled-tasks/route');
let permissions: typeof import('@/lib/auth/permissions');
const owned = {} as Record<'flows' | 'triggers' | 'jobs', { list: any; item: any; key: string }>;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  const result = await runSqliteMigrations(db);
  expect(result.errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxBotsPerUser: 0 });
  permissions = await import('@/lib/auth/permissions');
  for (const { id } of [alice, bob, admin]) {
    await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [
      id,
      `${id}@test.local`,
      id,
      '2026-01-01',
      '2026-01-01',
    ]);
  }
  bots = await import('@/app/api/adapters/[platform]/bots/route');
  bot = await import('@/app/api/adapters/[platform]/bots/[bot_id]/route');
  adapters = await import('@/app/api/adapters/route');
  adapter = await import('@/app/api/adapters/[platform]/route');
  tasks = await import('@/app/api/scheduled-tasks/route');
  owned.flows = {
    list: await import('@/app/api/flows/route'),
    item: await import('@/app/api/flows/[id]/route'),
    key: 'flow',
  };
  owned.triggers = {
    list: await import('@/app/api/triggers/route'),
    item: await import('@/app/api/triggers/[id]/route'),
    key: 'trigger',
  };
  owned.jobs = {
    list: await import('@/app/api/jobs/route'),
    item: await import('@/app/api/jobs/[id]/route'),
    key: 'job',
  };
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  state.user = alice;
});

const telegram = { platform: 'telegram' };
const createBot = async (body: object = {}) =>
  (await call(bots.POST, 'POST', { name: 'A', config: { accessToken: 'alice-token' }, ...body }, telegram))
    .body.bot;

const createJob = async (): Promise<string> =>
  (await call(owned.jobs.list.POST, 'POST', { name: 'j' })).body.job.id;

describe('机器人', () => {
  it('对方读不到、改不了、删不掉', async () => {
    const created = await createBot();
    const params = { ...telegram, bot_id: created.id };
    state.user = bob;
    expect((await call(bot.GET, 'GET', undefined, params)).status).toBe(403);
    expect((await call(bot.PUT, 'PUT', { name: 'x' }, params)).status).toBe(403);
    expect((await call(bot.DELETE, 'DELETE', undefined, params)).status).toBe(403);
    expect((await call(bots.GET, 'GET', undefined, telegram)).body.bots).toEqual([]);
    expect(await permissions.listAccessibleBots('telegram')).toEqual([]);
    expect(await permissions.getAccessibleBot(created.id)).toBeNull();

    state.user = alice;
    expect((await call(bot.GET, 'GET', undefined, params)).body.bot.name).toBe('A');
    expect((await permissions.listAccessibleBots()).map((b) => b.id)).toContain(created.id);
  });

  it('自带编号不能覆盖别人的机器人', async () => {
    const created = await createBot();
    state.user = bob;
    const other = await createBot({ id: created.id, name: 'B' });
    expect(other.id).not.toBe(created.id);
    await expect(data.saveBot({ ...created, ownerId: 'bob' })).rejects.toThrow('已属于其他用户');
    expect((await data.getBot(created.id))?.ownerId).toBe('alice');
  });

  it('token 加密存库，旧的明文仍能读取', async () => {
    const created = await createBot();
    const read = () =>
      db.queryOne<{ config: string }>('SELECT config FROM bots WHERE id = ?', [created.id]);
    expect((await read())?.config).toContain('sb1:');
    expect((await data.getBot(created.id))?.config).toMatchObject({ accessToken: 'alice-token' });

    await db.execute('UPDATE bots SET config = ? WHERE id = ?', ['{"accessToken":"old"}', created.id]);
    const old = await data.getBot(created.id);
    expect(old?.config).toEqual({ accessToken: 'old' });
    await data.updateBot(old!);
    expect((await read())?.config).toContain('sb1:');
  });

  it('接口不返回凭据；留空保留原值，null 清除', async () => {
    const created = await createBot({ config: { accessToken: 'alice-token', secret: 'hook' } });
    const params = { ...telegram, bot_id: created.id };
    const seen = await call(bot.GET, 'GET', undefined, params);
    expect(seen.body.bot).toMatchObject({ config: {}, configuredSecrets: ['accessToken', 'secret'] });
    const put = await call(bot.PUT, 'PUT', { config: { accessToken: '', secret: null } }, params);
    const list = await call(bots.GET, 'GET', undefined, telegram);
    const detail = await call(adapter.GET, 'GET', undefined, telegram);
    expect(JSON.stringify([created, seen, put, list, detail])).not.toContain('alice-token');
    expect((await data.getBot(created.id))?.config).toMatchObject({ accessToken: 'alice-token' });
  });

  it('没有归属的机器人只给管理员，也不执行用户的流程', async () => {
    await data.saveBot({
      id: 'legacy', platform: 'telegram', name: 'L', enabled: true, config: {}, createdAt: 0, updatedAt: 0,
    });
    const params = { ...telegram, bot_id: 'legacy' };
    expect((await call(bot.GET, 'GET', undefined, params)).status).toBe(403);
    expect((await call(owned.flows.list.POST, 'POST', { name: 'mine', jobIds: [await createJob()] })).status).toBe(200);
    const snapshot = await data.getWebhookFlowRuntimeSnapshot(null);
    expect(snapshot.flows.every((f) => !f.ownerId)).toBe(true);
    state.user = admin;
    expect((await call(bot.GET, 'GET', undefined, params)).status).toBe(200);
  });

  it('收到消息时一次查齐的流程和单独读的一样，不混进别人的', async () => {
    const step = (id: string, order: number) => ({ id, type: 'log' as const, name: id, config: { order }, order });
    const job = (id: string, ownerId: string, count: number) =>
      data.saveJob({ id, name: id, enabled: true, ownerId, createdAt: 1, updatedAt: 1, steps: Array.from({ length: count }, (_, i) => step(`${id}-${i}`, i)) } as never);
    const flow = (id: string, ownerId: string, jobIds: string[], triggerIds: string[]) =>
      data.saveFlow({ id, name: id, enabled: true, eventType: 'message', priority: 1, ownerId, jobIds, triggerIds, targetKind: 'job', haltLowerPriorityAfterMatch: false, createdAt: 1, updatedAt: 1 } as never);
    const trigger = (id: string, ownerId: string) =>
      data.saveTrigger({ id, name: id, enabled: true, eventType: 'message', match: { type: 'always', pattern: '' }, permission: { allowRoles: ['normal'], allowEnvironments: ['private'] }, ownerId, createdAt: 1, updatedAt: 1 } as never);
    await job('ja', 'alice', 3);
    await job('jb', 'alice', 0);
    await job('jx', 'bob', 1);
    await trigger('ta', 'alice');
    await trigger('tb', 'alice');
    await flow('fa', 'alice', ['jb', 'ja'], ['ta', 'tb']);
    await flow('fb', 'alice', ['ja'], []);
    await flow('fx', 'bob', ['jx'], []);
    const { flows, jobs } = await data.getWebhookFlowRuntimeSnapshot('alice');
    expect(flows.find((f) => f.id === 'fa')!.jobIds).toEqual(['jb', 'ja']);
    expect(jobs.find((j) => j.id === 'ja')!.steps.map((x) => x.id)).toEqual(['ja-0', 'ja-1', 'ja-2']);
    for (const id of ['fa', 'fb']) expect(flows.find((f) => f.id === id)).toEqual(await data.getFlowForUser(id, 'alice'));
    for (const id of ['ja', 'jb']) expect(jobs.find((j) => j.id === id)).toEqual(await data.getJobForUser(id, 'alice'));
    expect([...flows, ...jobs].some((x) => x.ownerId === 'bob')).toBe(false);
  });

  it('管理员可以认领没有归属的机器人，之后执行自己的流程', async () => {
    await data.saveBot({
      id: 'old', platform: 'telegram', name: 'O', enabled: true, config: { a: 1 }, createdAt: 0, updatedAt: 0,
    });
    const params = { ...telegram, bot_id: 'old' };
    expect((await call(bot.PUT, 'PUT', { claim: true }, params)).status).toBe(403);
    state.user = admin;
    expect((await call(bot.PUT, 'PUT', { claim: true }, params)).status).toBe(200);
    expect(await data.getBot('old')).toMatchObject({ ownerId: 'admin', config: { a: 1 } });
    expect(await data.claimUnownedBot('old', 'bob')).toBe(false);
  });

  it('加密密钥变更后仍能列出、重新填写和删除', async () => {
    const created = await createBot();
    const params = { ...telegram, bot_id: created.id };
    vi.stubEnv('NEXTAUTH_SECRET', 'another-secret');
    try {
      expect((await call(bots.GET, 'GET', undefined, telegram)).status).toBe(200);
      expect((await call(bot.PUT, 'PUT', { enabled: false, config: {} }, params)).status).toBe(200);
      expect(await data.getBot(created.id)).toMatchObject({ configUnreadable: true, enabled: false });

      vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
      expect((await data.getBot(created.id))?.config).toMatchObject({ accessToken: 'alice-token' });

      vi.stubEnv('NEXTAUTH_SECRET', 'another-secret');
      await call(bot.PUT, 'PUT', { config: { accessToken: 'again' } }, params);
      const saved = await data.getBot(created.id);
      expect(saved?.config).toMatchObject({ accessToken: 'again' });
      expect(saved?.configUnreadable).toBeUndefined();
      expect((await call(bot.DELETE, 'DELETE', undefined, params)).status).toBe(200);
    } finally {
      vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
    }
  });

  it('定时任务不能使用对方的机器人', async () => {
    const created = await createBot();
    state.user = bob;
    const job = (await call(owned.jobs.list.POST, 'POST', { name: 'j' })).body.job;
    const res = await call(tasks.POST, 'POST', {
      name: 't', cronExpr: '0 * * * *', jobId: job.id, botId: created.id,
    });
    expect(res.status).toBe(403);

    // 归属在任务创建之后变化时，执行前也会再检查一次
    const { runScheduledTaskExecution } = await import('@/lib/runtime/scheduled-task-runner');
    const task = {
      id: 't', name: 't', enabled: true, ownerId: 'bob', jobId: job.id, botId: created.id,
      cronExpr: '* * * * *', timezone: 'UTC', lastRunAt: null, createdAt: 0, updatedAt: 0,
    };
    const mismatch = { ok: false, error: 'bot_owner_mismatch' };
    expect(await runScheduledTaskExecution(task, 'trace')).toEqual(mismatch);
    await db.execute('UPDATE bots SET owner_id = NULL WHERE id = ?', [created.id]);
    expect(await runScheduledTaskExecution(task, 'trace')).toEqual(mismatch);
  });
});

describe.each(['flows', 'triggers', 'jobs'] as const)('%s', (kind) => {
  const create = async (body: object = {}) => {
    const { list, key } = owned[kind];
    const required = kind === 'flows' ? { jobIds: [await createJob()] } : {};
    const res = await call(list.POST, 'POST', { name: 'mine', ...required, ...body });
    expect(res.status).toBe(200);
    return res.body[key];
  };

  it('对方读不到、改不了、删不掉', async () => {
    const { list, item, key } = owned[kind];
    const created = await create();
    state.user = bob;
    expect((await call(item.GET, 'GET', undefined, { id: created.id })).status).toBe(404);
    expect((await call(item.PUT, 'PUT', { name: 'x' }, { id: created.id })).status).toBe(404);
    expect((await call(item.DELETE, 'DELETE', undefined, { id: created.id })).status).toBe(404);
    const seen = (await call(list.GET, 'GET')).body[kind] as Array<{ id: string }>;
    expect(seen.map((x) => x.id)).not.toContain(created.id);
    expect((await create({ id: created.id })).id).not.toBe(created.id);

    state.user = alice;
    expect((await call(item.GET, 'GET', undefined, { id: created.id })).body[key].name).toBe('mine');
    expect(await call(item.PUT, 'PUT', { name: 'y' }, { id: created.id })).toMatchObject({ status: 200 });
  });

  it('全局数据只有管理员能改，改完仍是全局的', async () => {
    const { item } = owned[kind];
    const created = await create();
    await db.execute(`UPDATE ${kind} SET owner_id = NULL WHERE id = ?`, [created.id]);
    // 全局流程只能引用全局作业
    if (created.jobIds) await db.execute('UPDATE jobs SET owner_id = NULL WHERE id = ?', created.jobIds);
    expect((await call(item.PUT, 'PUT', { name: 'x' }, { id: created.id })).status).toBe(403);
    expect((await call(item.DELETE, 'DELETE', undefined, { id: created.id })).status).toBe(403);
    state.user = admin;
    expect((await call(item.PUT, 'PUT', { name: 'x' }, { id: created.id })).status).toBe(200);
    const row = await db.queryOne<{ owner_id: string | null }>(
      `SELECT owner_id FROM ${kind} WHERE id = ?`,
      [created.id]
    );
    expect(row?.owner_id ?? null).toBeNull();
    expect((await call(item.DELETE, 'DELETE', undefined, { id: created.id })).status).toBe(200);
    expect((await call(item.GET, 'GET', undefined, { id: created.id })).status).toBe(404);
  });
});

it('流程不能引用对方的作业和触发器', async () => {
  const job = (await call(owned.jobs.list.POST, 'POST', { name: 'j' })).body.job;
  const trigger = (await call(owned.triggers.list.POST, 'POST', { name: 't' })).body.trigger;
  const body = { name: 'f', jobIds: [job.id], triggerIds: [trigger.id] };
  expect((await call(owned.flows.list.POST, 'POST', body)).status).toBe(200);
  state.user = bob;
  const res = await call(owned.flows.list.POST, 'POST', body);
  expect(res.status).toBe(400);
  expect(res.body).toMatchObject({ missingJobIds: [job.id], missingTriggerIds: [trigger.id] });
});

it('步骤编号和别人重复时不影响双方', async () => {
  const steps = [{ id: 'step_1', type: 'log', name: 's', config: {}, order: 0 }];
  const first = (await call(owned.jobs.list.POST, 'POST', { name: 'a', steps })).body.job;
  state.user = bob;
  const second = (await call(owned.jobs.list.POST, 'POST', { name: 'b', steps })).body.job;
  expect((await data.getJobForUser(first.id, 'alice'))?.steps).toHaveLength(1);
  expect((await data.getJobForUser(second.id, 'bob'))?.steps).toHaveLength(1);
});

it('预设作业不能被普通用户删除', async () => {
  const preset = (await data.listJobsForUser('alice')).find((j) => j.ownerId === '__preset__');
  expect(preset).toBeDefined();
  const res = await call(owned.jobs.item.DELETE, 'DELETE', undefined, { id: preset!.id });
  expect(res.status).toBe(403);
  expect(await data.getJobForUser(preset!.id, 'alice')).not.toBeNull();
});

it('平台适配器配置只有管理员能看和改', async () => {
  const body = { platform: 'telegram', config: { key: 'platform-key' } };
  expect((await call(adapters.POST, 'POST', body)).status).toBe(403);
  expect((await call(adapter.PUT, 'PUT', body, telegram)).status).toBe(403);
  expect((await call(adapter.DELETE, 'DELETE', undefined, telegram)).status).toBe(403);
  state.user = admin;
  expect((await call(adapters.POST, 'POST', body)).status).toBe(200);
  expect(JSON.stringify((await call(adapters.GET, 'GET')).body)).toContain('platform-key');
  state.user = alice;
  expect(JSON.stringify((await call(adapters.GET, 'GET')).body)).not.toContain('platform-key');
  expect(JSON.stringify((await call(adapter.GET, 'GET', undefined, telegram)).body)).not.toContain(
    'platform-key'
  );
});

it('MCP 请求头加密存库，修改其他字段时保留', async () => {
  const headersJson = '{"Authorization":"Bearer mcp"}';
  const saved = await data.saveLlmMcpServer('alice', { name: 'm', url: 'https://example.com', headersJson });
  const raw = () =>
    db.queryOne<{ headers_json: string }>('SELECT headers_json FROM llm_mcp_servers WHERE id = ?', [saved.id]);
  expect((await raw())?.headers_json).toContain('sb1:');
  await data.saveLlmMcpServer('alice', { id: saved.id, name: 'n', url: 'https://example.com' });
  expect((await data.getLlmMcpServerRuntimeForOwner(saved.id, 'alice'))?.headersJson).toBe(headersJson);
  expect(await data.getLlmMcpServerRuntimeForOwner(saved.id, 'bob')).toBeNull();
});

describe('模型、技能、工具、MCP 和 Agent', () => {
  const manage = ['agents:read', 'agents:manage'];
  const owner = { id: 'alice', permissions: manage };
  const other = { id: 'bob', permissions: manage };
  const apiKey = 'alice-model-key';

  const kinds = {
    'vendor-profiles': {
      list: () => import('@/app/api/llm/vendor-profiles/route'),
      item: () => import('@/app/api/llm/vendor-profiles/[id]/route'),
      key: 'profile',
      all: 'profiles',
    },
    'vendor-models': {
      list: () => import('@/app/api/llm/vendor-models/route'),
      item: () => import('@/app/api/llm/vendor-models/[id]/route'),
      key: 'model',
      all: 'models',
    },
    skills: {
      list: () => import('@/app/api/llm/skills/route'),
      item: () => import('@/app/api/llm/skills/[id]/route'),
      key: 'skill',
      all: 'skills',
    },
    tools: {
      list: () => import('@/app/api/llm/tools/route'),
      item: () => import('@/app/api/llm/tools/[id]/route'),
      key: 'tool',
      all: 'tools',
    },
    'mcp-servers': {
      list: () => import('@/app/api/llm/mcp-servers/route'),
      item: () => import('@/app/api/llm/mcp-servers/[id]/route'),
      key: 'server',
      all: 'servers',
    },
    agents: {
      list: () => import('@/app/api/agents/route'),
      item: () => import('@/app/api/agents/[id]/route'),
      key: 'agent',
      all: 'agents',
    },
  };
  type Kind = keyof typeof kinds;

  const create = async (kind: Kind, body: object) => {
    const { list, key } = kinds[kind];
    const res = await call((await list()).POST, 'POST', body);
    expect(res).toMatchObject({ status: 200 });
    return res.body[key] as { id: string };
  };
  const createProfile = () =>
    create('vendor-profiles', { vendorKind: 'openai', name: 'mine', apiBaseUrl: 'https://example.com', apiKey });
  const createModel = async () =>
    create('vendor-models', { profileId: (await createProfile()).id, modelId: 'mine' });
  const creators: Record<Kind, () => Promise<{ id: string }>> = {
    'vendor-profiles': createProfile,
    'vendor-models': createModel,
    skills: () => create('skills', { name: 'mine', content: 'c' }),
    tools: () => create('tools', { name: 'mine', definitionJson: {} }),
    'mcp-servers': () =>
      create('mcp-servers', { name: 'mine', url: 'https://example.com', headersJson: { key: 'alice-header' } }),
    agents: async () => create('agents', { name: 'mine', configuredModelId: (await createModel()).id }),
  };

  beforeEach(() => {
    state.user = owner;
  });

  it.each(Object.keys(kinds) as Kind[])('%s：对方读不到、改不了、删不掉', async (kind) => {
    const { all, key } = kinds[kind];
    const [list, item] = [await kinds[kind].list(), await kinds[kind].item()];
    const { id } = await creators[kind]();

    state.user = other;
    expect((await call(item.GET, 'GET', undefined, { id })).status).toBe(404);
    expect((await call(item.PUT, 'PUT', { name: 'x', displayName: 'x' }, { id })).status).toBe(404);
    expect((await call(item.DELETE, 'DELETE', undefined, { id })).status).toBe(404);
    const seen = (await call(list.GET, 'GET')).body[all] as Array<{ id: string }>;
    expect(seen.map((x) => x.id)).not.toContain(id);

    state.user = owner;
    const mine = await call(item.GET, 'GET', undefined, { id });
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body[key])).toContain('mine');
    expect(JSON.stringify(mine.body)).not.toContain(apiKey);
  });

  it('不能把对方的模型、技能、工具或 MCP 接到自己的 Agent', async () => {
    const ids = {
      profile: (await creators['vendor-profiles']()).id,
      model: (await creators['vendor-models']()).id,
      skillIds: [(await creators.skills()).id],
      toolIds: [(await creators.tools()).id],
      mcpServerIds: [(await creators['mcp-servers']()).id],
    };
    state.user = other;
    const models = await kinds['vendor-models'].list();
    expect((await call(models.POST, 'POST', { profileId: ids.profile, modelId: 'm' })).status).toBe(500);
    const agents = await kinds.agents.list();
    expect((await call(agents.POST, 'POST', { name: 'a', configuredModelId: ids.model })).status).toBe(500);
    const configuredModelId = (await createModel()).id;
    for (const link of ['skillIds', 'toolIds', 'mcpServerIds'] as const) {
      const res = await call(agents.POST, 'POST', { name: link, configuredModelId, [link]: ids[link] });
      expect(res.status).toBe(500);
      expect(res.body.error).toContain('access denied');
    }
    for (const agent of await data.getLlmAgentsByOwner('bob')) {
      expect(JSON.stringify(agent)).not.toContain(ids.skillIds[0]);
      expect(JSON.stringify(agent)).not.toContain(ids.toolIds[0]);
      expect(JSON.stringify(agent)).not.toContain(ids.mcpServerIds[0]);
    }
  });
});

it('定时任务：对方读不到、改不了、删不掉，列表不返回机器人凭据', async () => {
  const item = await import('@/app/api/scheduled-tasks/[id]/route');
  const runs = await import('@/app/api/scheduled-tasks/[id]/runs/route');
  const created = await createBot();
  const res = await call(tasks.POST, 'POST', {
    name: 'mine', cronExpr: '0 * * * *', jobId: await createJob(), botId: created.id,
  });
  expect(res.status).toBe(200);
  const id = res.body.task.id;
  const list = await call(tasks.GET, 'GET');
  expect(list.body.bots.map((b: { id: string }) => b.id)).toContain(created.id);
  expect(JSON.stringify(list.body)).not.toContain('alice-token');

  state.user = bob;
  expect((await call(item.PATCH, 'PATCH', { name: 'x' }, { id })).status).toBe(404);
  await call(item.DELETE, 'DELETE', undefined, { id });
  expect((await call(runs.GET, 'GET', undefined, { id })).status).toBe(404);
  expect(JSON.stringify((await call(tasks.GET, 'GET')).body)).not.toContain(id);
  expect((await data.getScheduledTaskForUser(id, 'alice'))?.name).toBe('mine');
});

it('不能用对方的机器人发消息', async () => {
  const send = await import('@/app/api/chat/send/route');
  const created = await createBot();
  state.user = bob;
  const body = { platform: 'telegram', bot_id: created.id, text: 'hi', peer_id: '1', peer_type: 'private' };
  expect((await call(send.POST, 'POST', body)).status).toBe(403);
});

it('删除 Agent、模型、技能和工具不影响对方，也不能删除预设', async () => {
  const profile = await data.saveLlmVendorProfile('alice', {
    vendorKind: 'openai', name: 'p', apiBaseUrl: 'https://example.com', apiKey: 'k',
  });
  const model = await data.saveLlmVendorModel('alice', { profileId: profile.id, modelId: 'm' });
  const skill = await data.saveLlmSkill('alice', { name: 's', content: 'c' });
  const tool = await data.saveLlmTool('alice', { name: 't', definitionJson: '{}' });
  const agent = await data.saveLlmAgent('alice', {
    name: 'a', configuredModelId: model.id, skillIds: [skill.id], toolIds: [tool.id],
  });
  const before = await data.getLlmAgentForOwner(agent.id, 'alice');
  expect(before).toMatchObject({ configuredModelId: model.id });

  expect(await data.deleteLlmAgent(agent.id, 'bob')).toBe(false);
  expect(await data.deleteLlmVendorModel(model.id, 'bob')).toBe(false);
  expect(await data.deleteLlmVendorProfile(profile.id, 'bob')).toBe(false);
  expect(await data.deleteLlmSkill(skill.id, 'bob')).toBe(false);
  expect(await data.deleteLlmTool(tool.id, 'bob')).toBe(false);
  expect(await data.getLlmAgentForOwner(agent.id, 'alice')).toEqual(before);

  const preset = (await data.getLlmSkillsByOwner('bob')).find((x) => x.ownerId === '__preset__');
  expect(await data.deleteLlmSkill(preset!.id, 'bob')).toBe(false);
  expect(await data.getLlmSkillForOwner(preset!.id, 'bob')).not.toBeNull();

  expect(await data.deleteLlmVendorModel(model.id, 'alice')).toBe(true);
  expect(await data.deleteLlmAgent(agent.id, 'alice')).toBe(true);
});

it('删除用户时一并删除其数据，不会变成所有人可见', async () => {
  await db.execute(
    "INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES ('leaver', 'l', 1, '2026-01-01', '2026-01-01')",
    []
  );
  state.user = { id: 'leaver', permissions: member };
  const created = await createBot();
  const jobId = await createJob();
  const flow = (await call(owned.flows.list.POST, 'POST', { name: 'f', jobIds: [jobId] })).body.flow;
  const skill = await data.saveLlmSkill('leaver', { name: 's', content: 'c' });
  await data.deleteUser('leaver');
  expect(await db.queryOne('SELECT id FROM llm_skills WHERE id = ?', [skill.id])).toBeNull();
  expect(await data.getBot(created.id)).toBeNull();
  expect(await data.getJobForUser(jobId, 'bob')).toBeNull();
  expect(await data.getFlowForUser(flow.id, 'bob')).toBeNull();
});

it('预设资源库不能当作用户删除', async () => {
  expect(await data.deleteUser('__preset__')).toBe(false);
  expect((await data.listJobsForUser('alice')).some((j) => j.ownerId === '__preset__')).toBe(true);
});
