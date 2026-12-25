import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { JobContext } from '@/core/flow/types';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-unanswered-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));
const safeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

let db: typeof import('@/lib/data-layer').db;
let knowledge: typeof import('@/lib/bots/knowledge');
let unanswered: typeof import('@/lib/bots/unanswered');
let agentId: string;

type Body = { messages: { role: string; content: string }[]; tools?: unknown };
const sent = (i: number): Body => JSON.parse(safeFetch.mock.calls[i][1].body);
const says = (content: string) => async () => Response.json({ choices: [{ message: { content } }] });
const filler = Array.from({ length: 300 }, (_, i) => `第 ${i} 条：公司历史与团队文化的一段介绍文字，和客户没有关系。`).join('\n\n');

async function ask(text: string, platform = 'telegram', extra: object = {}) {
  const { executeLlmAgent } = await import('@/core/flow/step-handlers/llm-agent');
  const context = {
    variables: {},
    bot: { id: 'b1', ownerId: 'alice', startTyping: () => () => undefined },
    flow: { id: 'f1', ownerId: 'alice' },
    event: { type: 'message', platform, botId: 'b1', sender: { userId: 'u1' }, content: [], rawContent: text },
    ...extra,
  } as unknown as JobContext;
  await executeLlmAgent(
    { type: 'llm_agent', config: { agentId, userPrompt: text } } as never,
    context,
    async () => ({ ok: true, payload: '' }),
  );
  return context.variables.llmReply;
}

async function call(handler: unknown, body?: unknown, params: object = {}) {
  const req = new NextRequest('http://test.local/api', {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res: Response = await (handler as (r: NextRequest, c: object) => Promise<Response>)(req, {
    params: Promise.resolve({ bot_id: 'b1', ...params }),
  });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  knowledge = await import('@/lib/bots/knowledge');
  unanswered = await import('@/lib/bots/unanswered');
  const { SYSTEM_ROLES } = await import('@/types/auth');
  state.user.permissions = [...SYSTEM_ROLES.MEMBER.permissions];
  const data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute('INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [id, id, '2026-01-01', '2026-01-01']);
  }
  await data.saveBot({ id: 'b1', platform: 'telegram', name: 'b', enabled: true, config: {}, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
  const profile = await data.saveLlmVendorProfile('alice', { vendorKind: 'openai', name: 'n', apiBaseUrl: 'https://llm.test', apiKey: 'k' });
  const model = await data.saveLlmVendorModel('alice', { profileId: profile.id, modelId: 'm', displayName: 'm' });
  agentId = (await data.saveLlmAgent('alice', { name: 'a', configuredModelId: model.id })).id;
});

beforeEach(async () => {
  state.user.id = 'alice';
  safeFetch.mockReset();
  await db.execute('DELETE FROM bot_documents');
  await db.execute('DELETE FROM bot_unanswered');
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('去掉各种写法的标记，没有标记时不改回答', () => {
  const take = unanswered.takeUnansweredMark;
  expect(take('不确定。\n[[NO_ANSWER: 能寄到海外吗？]]')).toEqual({ content: '不确定。', question: '能寄到海外吗？' });
  expect(take('不确定。\n\n**[[no answer：能寄吗]]**')).toEqual({ content: '不确定。', question: '能寄吗' });
  expect(take('不确定 `\\[\\[NO\\_ANSWER: a\\]\\]`')).toEqual({ content: '不确定', question: 'a' });
  expect(take('不确定\n[[NO_ANSWER]]')).toEqual({ content: '不确定', question: '' });
  expect(take('不确定\n[[NO_ANSWER: 没写完')).toMatchObject({ content: '不确定' });
  // 标记前后的正文都留下
  expect(take('A [[NO_ANSWER: 问题[x]能吗]] B')).toEqual({ content: 'A B', question: '问题[x]能吗' });
  expect(take('X\n[[NO_ANSWER: 没写完\n\n联系 [官网](http://a)。').content).toBe('X\n\n\n联系 [官网](http://a)。');
  expect(take('不确定。\n[[NO_ANSWER: 我想问\n能寄到海外吗？]]\n再见')).toEqual({ content: '不确定。\n\n再见', question: '我想问 能寄到海外吗？' });
  expect(take('> [[NO_ANSWER: 能用[x]]]')).toEqual({ content: '', question: '能用[x]' });
  expect(take('好 【【**NO_ANSWER**：q】】')).toEqual({ content: '好', question: 'q' });
  const started = performance.now();
  for (const c of [' ', '*', '`', '\\', '[', '[[NO_ANSWER', '[[NO_ANSWER\n', ']']) take(`${c.repeat(100_000 / c.length)}x [[NO_ANSWER`);
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(take('  见 [[附录]] [1] \n')).toEqual({ content: '  见 [[附录]] [1] \n', question: null });
});

it('资料多时先换说法再查，换说法失败也照常回答；资料少时不多请求', async () => {
  const price = { name: '收费标准', content: `${filler}\n\n# 收费标准\n基础版每月 29 元。` };
  await knowledge.saveDocument('b1', price);
  safeFetch.mockImplementationOnce(says('价格 收费标准')).mockImplementationOnce(says('29 元'));
  expect(await ask('要花多少钱')).toBe('29 元');
  expect(safeFetch).toHaveBeenCalledTimes(2);
  expect(sent(0).messages[1].content).toContain('收费标准');
  expect(sent(1).messages[0].content).toContain('基础版每月 29 元');

  safeFetch.mockReset().mockImplementationOnce(async () => new Response('x', { status: 400 })).mockImplementationOnce(says('不清楚'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect(await ask('要花多少钱')).toBe('不清楚');

  // 刚失败过，先不再试
  safeFetch.mockReset().mockImplementation(says('不清楚'));
  await ask('要花多少钱');
  expect(safeFetch).toHaveBeenCalledTimes(1);

  await db.execute('DELETE FROM bot_documents');
  await knowledge.saveDocument('b1', { name: '价格', content: '29 元' });
  safeFetch.mockReset().mockImplementation(says('29 元'));
  await ask('多少钱');
  expect(safeFetch).toHaveBeenCalledTimes(1);
});

it('每分钟次数用完后不再请求模型', async () => {
  await knowledge.saveDocument('b1', { name: '介绍', content: filler });
  safeFetch.mockImplementation(says('好'));
  const platform = { perMinute: { ai: 1, api: 1, bot: 1 } };
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => ask('你好吗', 'telegram', { platform })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(safeFetch).toHaveBeenCalledTimes(1);
});

it('记下答不上来的问题，对方看不到标记；试一试和没有资料时不记', async () => {
  safeFetch.mockImplementation(says('不确定。\n[[NO_ANSWER: 能寄到海外吗？]]'));
  await ask('能寄吗');
  expect(sent(0).messages[0].role).toBe('user');
  expect(await unanswered.listUnanswered('b1')).toEqual([]);

  await knowledge.saveDocument('b1', { name: '价格', content: '29 元' });
  expect(await ask('能寄吗', 'sandbox')).toBe('不确定。');
  expect(await unanswered.listUnanswered('b1')).toEqual([]);
  expect(await ask('能寄吗')).toBe('不确定。');
  await unanswered.recordUnanswered('b1', '能寄到海外吗');
  expect(await unanswered.listUnanswered('b1')).toMatchObject([{ question: '能寄到海外吗？', times: 2 }]);

  // 只写了标记，或者消息里没有文字
  safeFetch.mockImplementation(says('[[NO_ANSWER: 能寄到海外吗？]]'));
  expect(await ask('能寄吗')).toBe('这个问题我暂时不清楚。');
  expect(await ask('')).toBe('这个问题我暂时不清楚。');
  await db.execute('DELETE FROM bot_unanswered WHERE question <> ?', ['能寄到海外吗？']);

  // 模型没写问题时记原话；记录失败不影响回答
  safeFetch.mockImplementation(says('不确定。[[NO_ANSWER]]'));
  await ask('营业到几点');
  expect((await unanswered.listUnanswered('b1')).map((q) => q.question)).toEqual(['能寄到海外吗？', '营业到几点']);
  await db.execute('ALTER TABLE bot_unanswered RENAME TO x');
  expect(await ask('营业到几点')).toBe('不确定。');
  await db.execute('ALTER TABLE x RENAME TO bot_unanswered');
});

it('补充的答案写进同一份资料，忽略的不再出现，别人不能操作', async () => {
  const list = await import('@/app/api/bots/[bot_id]/unanswered/route');
  const item = await import('@/app/api/bots/[bot_id]/unanswered/[question_id]/route');
  for (const q of ['能寄到海外吗', '几点开门', '你喜欢我吗']) await unanswered.recordUnanswered('b1', q);
  const ids = Object.fromEntries((await unanswered.listUnanswered('b1')).map((q) => [q.question, q.id]));

  state.user.id = 'bob';
  expect((await call(list.GET)).status).toBe(403);
  expect((await call(item.POST, { question: 'a', answer: 'b' }, { question_id: ids['几点开门'] })).status).toBe(403);
  expect((await call(item.DELETE, undefined, { question_id: ids['几点开门'] })).status).toBe(403);
  state.user.id = 'alice';

  expect((await call(item.POST, { question: '几点开门', answer: ' ' }, { question_id: ids['几点开门'] })).status).toBe(400);
  expect((await call(item.POST, { question: '几点开门', answer: '九点' }, { question_id: ids['几点开门'] })).status).toBe(200);
  expect((await call(item.POST, { question: '能寄到海外吗', answer: '不能' }, { question_id: ids['能寄到海外吗'] })).status).toBe(200);
  expect((await call(item.POST, { question: 'a', answer: 'b' }, { question_id: ids['几点开门'] })).status).toBe(404);
  for (const q of ['问题一', '问题二', '问题三']) await unanswered.recordUnanswered('b1', q);
  const more = (await unanswered.listUnanswered('b1')).filter((q) => q.question.startsWith('问题'));
  await Promise.all(more.map((q) => unanswered.answerUnanswered('b1', q.id, { question: q.question, answer: '同时' }, '补充问答')));
  const documents = await knowledge.listDocuments('b1');
  expect(documents.map((d) => d.name)).toEqual(['补充问答']);
  const { content } = (await knowledge.getDocument('b1', documents[0].id))!;
  expect(content).toContain('问：几点开门\n答：九点\n\n问：能寄到海外吗\n答：不能');
  for (const { question } of more) expect(content).toContain(`问：${question}\n答：同时`);
  expect(documents[0].chars).toBe(content.length);

  expect((await call(item.DELETE, undefined, { question_id: ids['你喜欢我吗'] })).status).toBe(200);
  await unanswered.recordUnanswered('b1', '你喜欢我吗');
  expect((await call(list.GET)).body).toEqual({ questions: [] });
});

it('只留最近的 100 个问题', async () => {
  await unanswered.recordUnanswered('b1', '忽略的');
  await unanswered.hideUnanswered('b1', (await unanswered.listUnanswered('b1'))[0].id);
  let now = Date.now() + 1_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now++);
  for (let i = 0; i < 105; i++) await unanswered.recordUnanswered('b1', `问题 ${i}`);
  clock.mockRestore();
  const left = (await unanswered.listUnanswered('b1')).map((q) => q.question);
  expect(left).toHaveLength(100);
  expect(left).not.toContain('问题 4');
  await unanswered.recordUnanswered('b1', '忽略的');
  expect((await unanswered.listUnanswered('b1')).map((q) => q.question)).not.toContain('忽略的');
});

it('读取网页：认出 GBK，拒绝非网页和过大的内容，限制次数', async () => {
  const { POST } = await import('@/app/api/bots/[bot_id]/documents/page/route');
  const url = 'https://shop.test/a';
  const gbk = Buffer.concat([Buffer.from('<meta charset="gbk"><p>'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3])]);
  safeFetch.mockImplementationOnce(async () => new Response(gbk, { headers: { 'content-type': 'text/html' } }));
  expect(await call(POST, { url })).toEqual({ status: 200, body: { text: '<meta charset="gbk"><p>你好', html: true } });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const reply of [
    new Response('x', { headers: { 'content-type': 'image/png' } }),
    new Response('x', { status: 404, headers: { 'content-type': 'text/html' } }),
    new Response(new Uint8Array(1.5 * 1024 * 1024 + 1), { headers: { 'content-type': 'text/html' } }),
  ]) {
    safeFetch.mockResolvedValueOnce(reply);
    expect((await call(POST, { url })).status).toBe(422);
  }
  for (const bad of ['', 'ftp://a.b', 'shop.test', 5]) expect((await call(POST, { url: bad })).status).toBe(400);
  state.user.id = 'bob';
  expect((await call(POST, { url })).status).toBe(403);
  state.user.id = 'alice';
  safeFetch.mockImplementation(async () => new Response('x', { headers: { 'content-type': 'text/plain' } }));
  const statuses: number[] = [];
  for (let i = 0; i < 20; i++) statuses.push((await call(POST, { url })).status);
  expect(statuses).toContain(429);
});
