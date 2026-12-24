import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-quick-'));
const member = SYSTEM_ROLES.MEMBER.permissions;
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));
const safeFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));

let data: typeof import('@/lib/persistence/data');
let start: (body: object) => Promise<{ status: number; body: any }>;
let sandbox: typeof import('@/lib/sandbox/run-chat-pipeline').runSandboxChatPipeline;

const bot = (id: string, ownerId: string) => ({
  id, platform: 'telegram', name: `bot-${id}`, enabled: true, config: { accessToken: 't' }, ownerId, createdAt: 1, updatedAt: 1,
});
const answer = (content: string) => () => Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
const connection = { vendorKind: 'openai', vendorName: 'OpenAI', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' };
const text = (value = '你好呀') => ({ kind: 'text', text: value });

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
  for (const id of ['alice', 'bob', 'carol', 'dave', 'erin']) {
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
  const { POST } = await import('@/app/api/onboarding/quick-start/route');
  start = async (body) => {
    const res = await POST(new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) }));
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
  expect((await start({ botId: 'alice-1', keyword: '价格', reply: text('99 元') })).status).toBe(200);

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

it('AI 回答：模型不通时不保存任何内容，超过上限时全部撤销', async () => {
  state.user = { id: 'carol', permissions: member };
  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'bad key' } }, { status: 401 }));
  const failed = await start({ botId: 'carol-1', reply: { kind: 'ai', connection } });
  expect(failed.status).toBe(400);
  expect(failed.body.error).toContain('bad key');
  expect(await counts('carol')).toEqual([0, 0, 0, 0, 0, 0]);

  await start({ botId: 'carol-1', keyword: 'a', reply: text() });
  await start({ botId: 'carol-1', keyword: 'b', reply: text() });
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
  const { buildRecords } = await import('@/lib/onboarding/quick-start');
  const own = (id: string) => ({ bot: bot(id, 'erin'), userId: 'erin', name: 'x', agentId: null });
  const say = async (content: string, botId: string) =>
    (await sandbox({ userId: 'erin', text: content, botId })).outbound.map((o) => o.text);

  // 控制台新建的流程默认优先级 100
  await add({ ...own('erin-1'), keyword: '/f1', text: '旧流程', priority: 100 });
  expect((await start({ botId: 'erin-1', reply: text('都回') })).status).toBe(200);
  expect(await say('/f1', 'erin-1')).toEqual(['旧流程']);
  expect(await say('你好', 'erin-1')).toEqual(['都回']);

  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxFlowsPerUser: 0 });
  await add({ ...own('erin-2'), keyword: '', text: '拦下', priority: 10 });
  const long = '长'.repeat(200);
  expect((await start({ botId: 'erin-2', keyword: long, reply: text('关键词') })).status).toBe(200);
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
