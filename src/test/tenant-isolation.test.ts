import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const viewer = ['adapters:read', 'bots:read', 'flows:read', 'agents:read'];
const alice = { id: 'alice', permissions: viewer };
const bob = { id: 'bob', permissions: viewer };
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
    expect((await data.getBot(created.id))?.config).toEqual({ accessToken: 'alice-token' });

    await db.execute('UPDATE bots SET config = ? WHERE id = ?', ['{"accessToken":"old"}', created.id]);
    const old = await data.getBot(created.id);
    expect(old?.config).toEqual({ accessToken: 'old' });
    await data.saveBot(old!);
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
    expect((await data.getBot(created.id))?.config).toEqual({ accessToken: 'alice-token' });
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
    await call(item.DELETE, 'DELETE', undefined, { id: created.id });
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
    state.user = admin;
    expect((await call(item.PUT, 'PUT', { name: 'x' }, { id: created.id })).status).toBe(200);
    const row = await db.queryOne<{ owner_id: string | null }>(
      `SELECT owner_id FROM ${kind} WHERE id = ?`,
      [created.id]
    );
    expect(row?.owner_id ?? null).toBeNull();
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
  await call(owned.jobs.item.DELETE, 'DELETE', undefined, { id: preset!.id });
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
