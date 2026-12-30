import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { JobContext } from '@/core/flow/types';
import type { ManagedLlmSettings } from '@/lib/billing/managed-llm-settings';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-managed-'));
const safeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));

let db: typeof import('@/lib/data-layer').db;
let chat: typeof import('@/lib/billing/managed-chat');
let settings: typeof import('@/lib/billing/managed-llm-settings');
let billing: typeof import('@/lib/billing/billing-settings');
let totals: typeof import('@/lib/billing/usage-totals');
let data: typeof import('@/lib/persistence/data');

const SECRET = 'platform-secret';
const REF = 'managed:small';
const request = { messages: [{ role: 'user' as const, content: '你好' }], timeoutMs: 1000 };
const reply = (total?: number) => async () =>
  Response.json({
    choices: [{ message: { content: '好' } }],
    ...(total ? { usage: { prompt_tokens: total - 10, completion_tokens: 10 } } : {}),
  });
const model = (id: string, price: number, requiresPaidPlan = false) => ({
  id,
  displayName: id,
  description: '',
  upstreamModel: `up-${id}`,
  inputPricePerMtokMicros: price,
  outputPricePerMtokMicros: price,
  cacheReadPricePerMtokMicros: 0,
  cacheWritePricePerMtokMicros: 0,
  requiresPaidPlan,
  enabled: true,
  isDefault: false,
});

const configure = (patch: Partial<ManagedLlmSettings> = {}) =>
  settings.saveManagedLlmSettings({
    ...settings.DEFAULT_MANAGED_LLM_SETTINGS,
    enabled: true,
    protocol: 'openai_compatible',
    apiBaseUrl: 'https://llm.test/v1',
    apiKey: SECRET,
    maxOutputTokens: 500,
    models: [model('small', 1_000_000), model('big', 10_000_000), model('paid', 1_000_000, true)],
    ...patch,
  });
const allow = (freeMonthlyTokens: number, freeMonthlyCreditUsdMicros = 0) =>
  billing.saveBillingSettings({
    ...billing.DEFAULT_BILLING_SETTINGS,
    free: { allowManagedModels: true, monthlyTokens: freeMonthlyTokens, monthlyCreditUsdMicros: freeMonthlyCreditUsdMicros },
  });
const used = async (user: string) => (await totals.getUserUsage(user)).tokens;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  chat = await import('@/lib/billing/managed-chat');
  settings = await import('@/lib/billing/managed-llm-settings');
  billing = await import('@/lib/billing/billing-settings');
  totals = await import('@/lib/billing/usage-totals');
  data = await import('@/lib/persistence/data');
});

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  safeFetch.mockReset().mockImplementation(reply(120));
  for (const table of ['ai_usage_totals', 'ai_usage_unlinked', 'llm_usage_ledger', 'oauth_accounts', 'llm_agents', 'users']) {
    await db.execute(`DELETE FROM ${table}`);
  }
  for (const id of ['alice', 'bob']) {
    await db.execute('INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [
      id,
      id,
      '2026-01-01',
      '2026-01-01',
    ]);
  }
  await configure();
  await allow(10_000);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('按实际用量计，密钥加密保存，换密钥时一起重新加密', async () => {
  await chat.managedChat('alice', REF, request);
  expect(await totals.getUserUsage('alice')).toEqual({ tokens: 120, costUsdMicros: 120 });
  expect(await totals.getSiteUsage()).toEqual({ tokens: 120, costUsdMicros: 120 });
  const { encryptStoredCredentials } = await import('@/lib/persistence/encrypt-credentials');
  expect((await encryptStoredCredentials()).failed).toEqual([]);
  const [row] = await db.query<{ v: string }>("SELECT settings_json AS v FROM platform_settings WHERE id = 'managed_llm'");
  expect(row.v).not.toContain(SECRET);
  expect((await settings.readManagedLlmSettings()).apiKey).toBe(SECRET);
});

it('并发请求加起来也不超过每个人的 token 上限', async () => {
  let inFlight = 0;
  let most = 0;
  safeFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    most = Math.max(most, ++inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    // 用满允许的长度
    return reply(1000 + JSON.parse(String(init.body)).max_tokens)();
  });
  const results = await Promise.allSettled(Array.from({ length: 30 }, () => chat.managedChat('alice', REF, request)));
  expect(most).toBeGreaterThan(1);
  expect(results.filter((r) => r.status === 'rejected').length).toBeGreaterThan(0);
  expect(await used('alice')).toBeGreaterThan(5000);
  expect(await used('alice')).toBeLessThanOrEqual(10_000);
  await expect(chat.managedChat('alice', REF, request)).rejects.toMatchObject({ code: 'USER_QUOTA_EXHAUSTED' });
  await chat.managedChat('bob', REF, request);
});

it('费用上限和全站预算同样先占用；换成备用模型也不超过预算', async () => {
  await allow(1_000_000, 2000);
  await chat.managedChat('alice', REF, request);
  await expect(chat.managedChat('alice', 'managed:big', request)).rejects.toMatchObject({ code: 'USER_QUOTA_EXHAUSTED' });

  await allow(1_000_000);
  const budget = { monthlyBudgetUsdMicros: 4000 };
  await configure(budget);
  await expect(chat.managedChat('bob', 'managed:big', request)).rejects.toMatchObject({ code: 'SITE_BUDGET_EXHAUSTED' });
  expect(await used('bob')).toBe(0);
  await configure({ ...budget, exhaustedAction: 'fallback', fallbackModelId: 'small' });
  safeFetch.mockImplementation(reply(1500));
  safeFetch.mockClear();
  await chat.managedChat('bob', 'managed:big', request);
  expect(JSON.parse(safeFetch.mock.calls[0][1].body).model).toBe('up-small');
  await chat.managedChat('bob', 'managed:big', request);
  await expect(chat.managedChat('bob', 'managed:big', request)).rejects.toMatchObject({ code: 'SITE_BUDGET_EXHAUSTED' });
  expect((await totals.getSiteUsage()).costUsdMicros).toBeLessThanOrEqual(4000);
});

it('回答长度以平台设置为准，不发送厂商另外收费的工具，太长的内容不发送', async () => {
  await configure({ extraJson: JSON.stringify({ http: { body: { max_tokens: 9999, top_k: 1 } } }) });
  const mine = { type: 'function', function: { name: 'f' } };
  await chat.managedChat('alice', REF, { ...request, maxTokens: 9999, tools: [mine, { type: 'web_search' }] });
  expect(JSON.parse(safeFetch.mock.calls[0][1].body)).toMatchObject({ max_tokens: 500, top_k: 1, tools: [mine] });
  await expect(
    chat.managedChat('alice', REF, { ...request, messages: [{ role: 'user', content: '长'.repeat(40_000) }] }),
  ).rejects.toMatchObject({ code: 'INPUT_TOO_LONG' });
  expect(safeFetch).toHaveBeenCalledTimes(1);
});

it('图片按张占用额度，不按数据长度算', async () => {
  await configure();
  safeFetch.mockImplementationOnce(async () => new Response('timeout', { status: 504 }));
  const images = [{ mediaType: 'image/png' as const, data: 'A'.repeat(200_000) }];
  await expect(
    chat.managedChat('alice', REF, { ...request, messages: [{ role: 'user', content: '这是什么', images }] }),
  ).rejects.toThrow('暂时不可用');
  expect(safeFetch).toHaveBeenCalledTimes(1);
  const reserved = await used('alice');
  expect(reserved).toBeGreaterThan(6000);
  expect(reserved).toBeLessThan(10_000);
});

it('被拒绝的请求退回额度，可能已经计费的不退；错误里没有平台账号的信息', async () => {
  safeFetch.mockImplementationOnce(async () => Response.json({ error: { message: 'org-123 欠费' } }, { status: 402 }));
  await expect(chat.managedChat('alice', REF, request)).rejects.toThrow(/^内置 AI 暂时不可用/);
  expect(await used('alice')).toBe(0);

  safeFetch.mockImplementationOnce(async () => new Response('timeout', { status: 504 }));
  await expect(chat.managedChat('alice', REF, request)).rejects.toThrow();
  const kept = await used('alice');
  expect(kept).toBeGreaterThan(1500);

  // 没有返回用量时按占用的数量计
  safeFetch.mockImplementationOnce(reply());
  await chat.managedChat('alice', REF, request);
  expect(await used('alice')).toBe(kept * 2);
  const ledger = await db.query('SELECT * FROM llm_usage_ledger');
  expect(ledger).toHaveLength(3);
  expect(JSON.stringify(ledger)).not.toContain('org-123');
});

it('用量表读写出错时不发请求', async () => {
  await db.execute('ALTER TABLE ai_usage_totals RENAME TO ai_usage_totals_x');
  await expect(chat.managedChat('alice', REF, request)).rejects.toThrow();
  await db.execute('ALTER TABLE ai_usage_totals_x RENAME TO ai_usage_totals');
  expect(safeFetch).not.toHaveBeenCalled();
});

it('注销后用同一个登录账号重新注册，额度不会重新计算', async () => {
  const link = (user: string) =>
    db.execute(
      'INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES (?, ?, ?, ?, ?)',
      [`oa-${user}`, user, 'profilehub', 'sub-1', '2026-01-01'],
    );
  // 解绑后再用，仍然记在原来的登录账号上
  await link('alice');
  expect(await data.unlinkOAuthAccount('oa-alice', 'alice')).toBe(true);
  await chat.managedChat('alice', REF, request);
  await data.deleteUser('alice');
  // 注销时还在运行的流程不能继续用
  await expect(chat.managedChat('alice', REF, request)).rejects.toThrow('暂时不可用');
  expect(await db.query("SELECT id FROM llm_usage_ledger WHERE user_id = 'alice'")).toEqual([]);
  await db.execute('DELETE FROM oauth_accounts');
  await link('bob');
  expect(await used('bob')).toBe(120);
});

it('退回额度时出错只退一次，不会多出额度', async () => {
  await db.execute(
    "INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES ('oa', 'alice', 'profilehub', 's', '2026')",
  );
  await chat.managedChat('alice', REF, request);
  await configure({ monthlyBudgetUsdMicros: 200 });
  const execute = db.execute.bind(db);
  let updates = 0;
  const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, params) => {
    // 两个占用成功、全站被拒、退回第一个、退回第二个时出错
    if (sql.startsWith('UPDATE ai_usage_totals') && ++updates === 5) throw new Error('down');
    return execute(sql, params);
  });
  await expect(chat.managedChat('alice', REF, request)).rejects.toMatchObject({ code: 'SITE_BUDGET_EXHAUSTED' });
  spy.mockRestore();
  const rows = await db.query<{ tokens: number }>("SELECT tokens FROM ai_usage_totals WHERE subject <> '*' ORDER BY tokens");
  expect(rows[0].tokens).toBe(120);
  expect(rows[1].tokens).toBeGreaterThan(120);
});

it('选用的内置模型停用后说明原因，仍然可以改名称', async () => {
  const agent = await data.saveLlmAgent('alice', { name: 'a', configuredModelId: REF });
  await configure({ models: [model('big', 1)] });
  expect(await data.getLlmAgentRuntime(agent.id, 'alice')).toMatchObject({ configuredModelId: REF });
  await data.saveLlmAgent('alice', { id: agent.id, name: 'b' });
  await expect(data.saveLlmAgent('alice', { name: 'c', configuredModelId: REF })).rejects.toThrow('预置模型无效');
  await expect(chat.managedChat('alice', REF, request)).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });
});

it('默认关闭；没有额度或套餐不够时不能使用，也不出现在自动回复的选项里', async () => {
  const { listReplyModels } = await import('@/lib/bots/reply-options');
  expect(settings.DEFAULT_MANAGED_LLM_SETTINGS.enabled).toBe(false);
  expect((await listReplyModels('alice')).map((m) => m.id)).toEqual([REF, 'managed:big']);
  await expect(chat.managedChat('alice', 'managed:paid', request)).rejects.toMatchObject({ code: 'PLAN_REQUIRED' });
  await allow(0);
  expect(await listReplyModels('alice')).toEqual([]);
  await expect(chat.managedChat('alice', REF, request)).rejects.toMatchObject({ code: 'PLAN_REQUIRED' });
  await allow(10_000);
  await configure({ enabled: false });
  expect(await listReplyModels('alice')).toEqual([]);
  await expect(chat.managedChat('alice', REF, request)).rejects.toMatchObject({ code: 'MANAGED_DISABLED' });
  expect(safeFetch).not.toHaveBeenCalled();
});

it('Agent 的自定义字段不能换掉内置模型和长度，多轮工具调用每轮都先占用额度', async () => {
  const tool = await data.saveLlmTool('alice', {
    name: 'ping',
    definitionJson: JSON.stringify({ type: 'function', function: { name: 'ping', parameters: { type: 'object' } } }),
  });
  const agent = await data.saveLlmAgent('alice', {
    name: 'a',
    configuredModelId: REF,
    extraJson: JSON.stringify({ extraBody: { model: 'expensive', max_tokens: 99_999 }, maxToolRounds: 60 }),
    toolIds: [tool.id],
  });
  const runtime = await data.getLlmAgentRuntime(agent.id, 'alice');
  expect(JSON.stringify([agent, runtime])).not.toContain(SECRET);
  expect(JSON.stringify([agent, runtime])).not.toContain('llm.test');

  safeFetch.mockImplementation(async () =>
    Response.json({
      choices: [{ message: { content: '', tool_calls: [{ id: 'c', function: { name: 'ping', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 1000, completion_tokens: 500 },
    }),
  );
  const { executeLlmAgent } = await import('@/core/flow/step-handlers/llm-agent');
  const context = {
    variables: {},
    bot: { id: 'b1', ownerId: 'alice', startTyping: () => () => undefined },
    flow: { id: 'f1', ownerId: 'alice' },
    event: { type: 'message', sender: { userId: 'u1' }, content: [{ type: 'text', data: { text: 'hi' } }], rawContent: 'hi' },
  } as unknown as JobContext;
  await expect(
    executeLlmAgent({ type: 'llm_agent', config: { agentId: agent.id } } as never, context, async () => ({ payload: 'ok' }) as never),
  ).rejects.toMatchObject({
    code: 'USER_QUOTA_EXHAUSTED',
  });
  expect(safeFetch.mock.calls.length).toBeGreaterThan(2);
  expect(JSON.parse(safeFetch.mock.calls[0][1].body)).toMatchObject({ model: 'up-small', max_tokens: 500 });
  expect(await used('alice')).toBeLessThanOrEqual(10_000);
});
