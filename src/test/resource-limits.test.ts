import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Bot } from '@/core/bot';
import en from '@/messages/en.json';
import zh from '@/messages/zh-CN.json';
import type { BotEvent, Job } from '@/types';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-limits-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
const safeFetch = vi.hoisted(() => vi.fn(async () => new Response('ok')));
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));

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
  for (const id of ['alice', 'bob', 'carol', 'admin']) {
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
  create = async (kind, body = { name: 'x', jobIds: ['shared'] }) => {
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
  state.user = { id: 'alice', permissions: [] };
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
  state.user = { id: 'bob', permissions: [] };
  await Promise.all(Array.from({ length: 10 }, () => create('flows')));
  expect(await data.countOwned('flows', 'bob')).toBeLessThanOrEqual(2);
  await create('flows');
  await create('flows');
  expect(await data.countOwned('flows', 'bob')).toBe(2);
  expect(await data.countOwned('flows', 'alice')).toBe(2);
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
  state.user = { id: 'admin', permissions: ['system:platform_settings'] };
  for (let i = 0; i < 4; i++) expect((await create('jobs')).status).toBe(200);
});

it('call_api 按机器人归属的用户限制频率，超过后不发请求', async () => {
  vi.useFakeTimers({ now: 0, toFake: ['Date'] });
  try {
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
    expect((await run('alice')).error).toContain('每分钟最多调用 3 次');
    expect((await run('bob')).success).toBe(true);
    vi.setSystemTime(61_000);
    expect((await run('alice')).success).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('保存中途失败不留下数据', async () => {
  state.user = { id: 'carol', permissions: [] };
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
      ])
    );
  }
});
