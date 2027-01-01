import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 接入一个 LINE 官方账号，从收到推送到发出回复都走真实流程，只替换 LINE 的接口 */

const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void background.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-line-'));
type Call = { method: string; path: string; body: any };
let calls: Call[] = [];
let respond: (call: Call) => Response | undefined;
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let create: typeof import('@/app/api/adapters/[platform]/bots/route').POST;
let settings: typeof import('@/lib/bots/bot-settings');
let seen: typeof import('@/lib/bots/webhook-seen').isWebhookSeen;
let threads: () => Promise<{ type: string; name: string }[]>;
let botId = '';

const USER = `U${'1'.repeat(32)}`;
const GROUP = `C${'2'.repeat(32)}`;
let n = 0;
const event = (more: object) => ({
  type: 'message',
  mode: 'active',
  timestamp: Date.now(),
  source: { type: 'user', userId: USER },
  webhookEventId: `E${++n}`,
  deliveryContext: { isRedelivery: false },
  replyToken: `R${n}`,
  ...more,
});
const says = (text: string, more: object = {}) => event({ message: { id: `M${n + 1}`, type: 'text', text }, ...more });
const inGroup = { source: { type: 'group', groupId: GROUP, userId: USER } };

const push = async (events: object[], secret = 'sec') => {
  const body = JSON.stringify({ destination: 'x', events });
  const res = await webhook(
    new NextRequest(`http://x/api/webhook/line/${botId}`, {
      method: 'POST',
      headers: { 'x-line-signature': createHmac('sha256', secret).update(body).digest('base64') },
      body,
    }),
    { params: Promise.resolve({ platform: 'line', bot_id: botId }) },
  );
  while (background.length) await Promise.all(background.splice(0));
  return res.status;
};
const add = async (config: object) => {
  const res = await create(new NextRequest('http://x', { method: 'POST', body: JSON.stringify({ name: '', config }) }), { params: Promise.resolve({ platform: 'line' }) });
  return { status: res.status, body: await res.json() };
};
const sent = () => calls.filter((c) => c.path.startsWith('/message/')).map((c) => [c.path, ...c.body.messages.map((m: any) => m.text ?? m.type)]);
const setReply = async (text: string) => {
  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  const res = await POST(new NextRequest('http://t', { method: 'POST', body: JSON.stringify({ reply: { kind: 'text', texts: [text] } }) }), { params: Promise.resolve({ bot_id: botId }) });
  expect(JSON.stringify(await res.json())).not.toContain('error');
};

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? 'GET', path: url.replace(/^https:\/\/api(-data)?\.line\.me\/v2\/bot/, ''), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const custom = respond(call);
    if (custom) return custom;
    if (call.path === '/info') return Response.json({ userId: 'Ubot', displayName: '小店客服' });
    if (call.path.endsWith('/summary')) return Response.json({ groupId: GROUP, groupName: '老顾客群' });
    if (/^\/profile\/|\/member\//.test(call.path)) return Response.json({ userId: USER, displayName: 'Hana', pictureUrl: 'https://profile.line-scdn.net/a' });
    if (call.path.startsWith('/message/')) return Response.json({ sentMessages: call.body.messages.map((_: unknown, i: number) => ({ id: `S${calls.length}-${i}` })) });
    return Response.json({});
  });
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')");
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  create = (await import('@/app/api/adapters/[platform]/bots/route')).POST;
  settings = await import('@/lib/bots/bot-settings');
  seen = (await import('@/lib/bots/webhook-seen')).isWebhookSeen;
  const { listThreads } = await import('@/lib/chat/threads');
  threads = () => listThreads({ id: botId, platform: 'line' } as never, '', 'zh-CN') as never;
});
beforeEach(() => {
  calls = [];
  respond = () => undefined;
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('token 不对时不接入；接入时取名并自动填好接收地址', async () => {
  respond = () => Response.json({ message: 'Authentication failed' }, { status: 401 });
  const bad = await add({ channelSecret: 'sec', accessToken: 'bad' });
  expect(bad).toMatchObject({ status: 400, body: { error: expect.stringContaining('LINE 不认可') } });

  expect((await add({ channelSecret: 'sec', accessToken: 'tok\u200b' })).status).toBe(400);

  calls = [];
  respond = () => undefined;
  const { status, body } = await add({ channelSecret: ' sec ', accessToken: 'tok' });
  expect(status).toBe(200);
  expect(body.bot.name).toBe('小店客服');
  expect(JSON.stringify(body)).not.toContain('tok"');
  botId = body.bot.id;
  expect(calls).toContainEqual({ method: 'PUT', path: '/channel/webhook/endpoint', body: { endpoint: `https://bot.test/api/webhook/line/${botId}` } });
  await setReply('您好');
});

it('签名不对时拒绝；检查地址的空推送通过，但不算已经接通', async () => {
  expect(await push([says('hi')], 'wrong')).toBe(401);
  expect(await push([])).toBe(200);
  expect(await seen(botId)).toBe(false);
  expect(sent()).toEqual([]);
});

it('一次推送里的几个事件都回复，重发的不再回复；会话里显示对方的名字', async () => {
  const events = [says('在吗'), says('在吗', { source: { type: 'user', userId: `U${'3'.repeat(32)}` } })];
  expect(await push(events)).toBe(200);
  expect(await seen(botId)).toBe(true);
  expect(sent()).toEqual([['/message/reply', '您好'], ['/message/reply', '您好']]);
  expect(calls.filter((c) => c.body?.replyToken).map((c) => c.body.replyToken)).toEqual(events.map((e) => e.replyToken));
  calls = [];
  expect(await push(events)).toBe(200);
  expect(sent()).toEqual([]);
  expect((await threads()).map((x) => x.name)).toContain('Hana');
});

it('回复 token 过期后改为主动发送；LINE 因为别的原因拒绝时不再发一次', async () => {
  await push([says('在吗', { timestamp: Date.now() - 120_000 })]);
  expect(sent()).toEqual([['/message/push', '您好']]);

  calls = [];
  respond = (c) => (c.path === '/message/reply' ? Response.json({ message: 'Invalid reply token' }, { status: 400 }) : undefined);
  await push([says('在吗')]);
  expect(sent().map((x) => x[0])).toEqual(['/message/reply', '/message/push']);
  expect(calls.at(-1)!.body.to).toBe(USER);

  calls = [];
  respond = (c) => (c.path === '/message/reply' ? Response.json({ message: 'The request body has 1 error(s)' }, { status: 400 }) : undefined);
  await push([says('在吗')]);
  expect(sent().some((x) => x[0] === '/message/push' && x[1] === '您好')).toBe(false);
});

it('加好友时发欢迎语', async () => {
  await settings.updateBotSettings(botId, (old) => ({ ...old, welcome: '欢迎光临' }));
  await push([event({ type: 'follow', follow: { isUnblocked: false } })]);
  expect(sent()).toEqual([['/message/reply', '欢迎光临']]);
});

it('群里只回答 @ 它和引用它的话', async () => {
  await push([event({ type: 'join', ...inGroup })]);
  await push([says('今天吃什么', inGroup)]);
  expect(sent()).toEqual([]);
  expect((await threads()).find((x) => x.type === 'group')?.name).toBe('老顾客群');

  await push([event({ ...inGroup, message: { id: 'at', type: 'text', text: '@小店客服 在吗', mention: { mentionees: [{ index: 0, length: 5, type: 'user', isSelf: true }] } } })]);
  expect(sent()).toHaveLength(1);
  const messageId = `S${calls.findIndex((c) => c.path === '/message/reply') + 1}-0`;
  calls = [];
  await push([event({ ...inGroup, message: { id: 'quote', type: 'text', text: '那明天呢', quotedMessageId: messageId } })]);
  expect(sent()).toHaveLength(1);
});

it('群里点了按钮也回答', async () => {
  await push([event({ ...inGroup, type: 'postback', postback: { data: '营业时间' } })]);
  expect(sent()).toHaveLength(1);
});

it('图片、长文字和按钮；一次最多 5 条，后面的主动发送', async () => {
  const { LineBot } = await import('@/adapters/line');
  const bot = new LineBot({ id: botId, platform: 'line', name: 'n', config: { accessToken: 'tok' } } as never);
  const extras = [{ type: 'buttons' as const, data: { buttons: [{ text: '营业时间' }, { text: '官网', url: 'https://shop.test/菜单' }] } }];
  const raw = says('x');
  const incoming = { type: 'message', subType: 'private', timestamp: Date.now(), sender: { userId: USER }, raw } as never;
  await bot.reply(incoming, [{ type: 'image', data: { url: 'https://bot.test/a.jpg' } }, { type: 'text', data: { text: '长'.repeat(20_001) } }, ...extras] as never);
  expect(sent().map(([path, ...m]) => [path, m.length])).toEqual([['/message/reply', 5], ['/message/push', 2]]);
  expect(calls[0].body.messages[0]).toEqual({ type: 'image', originalContentUrl: 'https://bot.test/a.jpg', previewImageUrl: 'https://bot.test/a.jpg' });
  expect(calls[1].body.messages[1].contents.body.contents.map((b: any) => b.action)).toEqual([
    { type: 'postback', label: '营业时间', data: '营业时间', displayText: '营业时间' },
    { type: 'uri', label: '官网', uri: 'https://shop.test/%E8%8F%9C%E5%8D%95' },
  ]);
});

it('主动发一次要用几条：群按人数算，不限或查不到时不写还剩多少', async () => {
  const { GET } = await import('@/app/api/bots/[bot_id]/push-cost/route');
  const ask = async (...groups: string[]) => {
    const res = await GET(new NextRequest(`http://t/api?${new URLSearchParams(groups.map((id) => ['group', id]))}`), { params: Promise.resolve({ bot_id: botId }) });
    return { status: res.status, body: await res.json() };
  };
  const ROOM = `R${'3'.repeat(32)}`;
  const LEFT = `C${'4'.repeat(32)}`;
  respond = (c) => {
    if (c.path === `/group/${GROUP}/members/count`) return Response.json({ count: 100 });
    if (c.path === `/room/${ROOM}/members/count`) return Response.json({ count: 3 });
    if (c.path === '/message/quota') return Response.json({ type: 'limited', value: 200 });
    if (c.path === '/message/quota/consumption') return Response.json({ totalUsage: 150 });
    if (c.path.endsWith('/members/count')) return Response.json({ message: 'Not found' }, { status: 404 });
  };
  expect((await ask(GROUP, ROOM)).body).toEqual({ cost: 103, unsure: false, left: 50 });
  expect((await ask(GROUP, LEFT)).body).toEqual({ cost: 100, unsure: true, left: 50 });
  // 人数一小时查一次
  expect(calls.filter((c) => c.path === `/group/${GROUP}/members/count`)).toHaveLength(1);
  respond = (c) => (c.path === '/message/quota' ? Response.json({ type: 'none' }) : undefined);
  expect((await ask(GROUP)).body).toEqual({ cost: 100, unsure: false, left: null });
  expect((await ask('../../message/quota')).status).toBe(400);
});
