import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 扫码接入 QQ 机器人，再从长连接收到消息并回复。只替换扫码 SDK、QQ 的接口和连接 */

const background = vi.hoisted(() => [] as Promise<unknown>[]);
const scan = vi.hoisted(() => ({ callbacks: null as any, stopped: 0 }));
const me = vi.hoisted(() => ({ id: 'alice' }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void background.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@tencent-connect/qqbot-connector', () => ({
  startQrConnect: (callbacks: unknown) => {
    scan.callbacks = callbacks;
    return () => void scan.stopped++;
  },
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: me.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-qq-scan-'));
const sent: { path: string; body: any }[] = [];
let route: typeof import('@/app/api/qq-scan/route');
let bots: typeof import('@/lib/persistence/data').getBotsByPlatform;
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let seen: typeof import('@/lib/bots/webhook-seen').isWebhookSeen;

/** QQ 那头的连接：第一次按权限不够拒绝，之后放行 */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  static refuse = 1;
  readyState = 1;
  got: any[] = [];
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    setTimeout(() => this.push({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }
  push = (payload: object) => this.onmessage?.({ data: JSON.stringify(payload) });
  send(data: string) {
    const payload = JSON.parse(data);
    this.got.push(payload);
    if (payload.op === 2 && FakeSocket.refuse-- > 0) setTimeout(() => this.drop(4014));
    else if (payload.op === 2) setTimeout(() => this.push({ op: 0, t: 'READY', s: 1, d: { session_id: 'S1' } }));
    else if (payload.op === 6) setTimeout(() => this.push({ op: 0, t: 'RESUMED', s: payload.d.seq, d: '' }));
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  close(code: number) {
    if (this.readyState === 1) this.drop(code);
  }
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

const begin = async () => (await (await route.POST()).json()).id as string;
const ask = async (id: string) => (await route.PUT(new NextRequest(`http://x/api/qq-scan?id=${id}`, { method: 'PUT' }))).json();
const says = (id: string, content: string, s: number) =>
  last().push({ op: 0, id: `C2C_MESSAGE_CREATE:${id}`, t: 'C2C_MESSAGE_CREATE', s, d: { id, content, timestamp: new Date().toISOString(), author: { user_openid: 'U1' } } });

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('LONG_RUNNING', '1');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === '127.0.0.1') {
      const res = await webhook(new NextRequest(url, { method: 'POST', headers: init.headers, body: init.body as string }), {
        params: Promise.resolve({ platform: 'qq', bot_id: pathname.split('/').pop()! }),
      });
      while (background.length) await Promise.all(background.splice(0));
      return res;
    }
    if (pathname.endsWith('/getAppAccessToken') && String(init.body).includes('wrong')) return Response.json({ code: 100016, message: 'invalid appid or secret' });
    if (pathname.endsWith('/getAppAccessToken')) return Response.json({ access_token: 'T', expires_in: '7200' });
    if (pathname === '/gateway') return Response.json({ url: 'wss://qq.test/ws' });
    if (pathname === '/users/@me') return Response.json({ id: 'B', username: '小店客服' });
    sent.push({ path: pathname, body: init.body ? JSON.parse(String(init.body)) : null });
    return Response.json({ id: `S${sent.length}`, timestamp: 1 });
  });
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', 'a', 1, '2026-01-01', '2026-01-01')`);
  route = await import('@/app/api/qq-scan/route');
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  bots = (await import('@/lib/persistence/data')).getBotsByPlatform;
  seen = (await import('@/lib/bots/webhook-seen')).isWebhookSeen;
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('扫码后自动接好，密钥不经过浏览器，接着就能收到消息并回复', async () => {
  const id = await begin();
  expect(await ask(id)).toEqual({ state: 'starting' });
  scan.callbacks.onQrDisplayed('https://q.qq.com/scan?x=1');
  const waiting = await ask(id);
  expect(waiting).toMatchObject({ state: 'waiting', url: 'https://q.qq.com/scan?x=1' });
  expect(decodeURIComponent(waiting.image.split(',')[1])).toContain('<svg');

  // 别人拿到编号也看不到
  me.id = 'bob';
  expect(await ask(id)).toEqual({ state: 'over' });
  me.id = 'alice';

  scan.callbacks.onSuccess([{ appId: '1001', appSecret: 'very-secret-value' }]);
  const done = await ask(id);
  expect(done).toEqual({ state: 'done', botId: expect.any(String) });
  // 手机切到后台、没等到结果的，回来再问还是这个机器人
  expect(await ask(id)).toEqual(done);

  const [bot] = await bots('qq', 'alice');
  expect(bot).toMatchObject({ id: done.botId, name: '小店客服', config: { appId: '1001', appSecret: 'very-secret-value', receive: 'socket' } });
  // 第一次要的权限太多被拒绝，少要一些再连
  const wanted = FakeSocket.all.map((s) => s.got[0].d.intents);
  expect(wanted).toHaveLength(2);
  expect(wanted[1]).toBeLessThan(wanted[0]);
  expect(await seen(bot.id)).toBe(true);
  const { hearsTaps } = await import('@/adapters/qq/session');
  await vi.waitFor(async () => expect(await hearsTaps(bot.id)).toBe(true));

  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  await POST(new NextRequest('http://t', { method: 'POST', body: JSON.stringify({ reply: { kind: 'text', texts: ['九点开门'] } }) }), { params: Promise.resolve({ bot_id: bot.id }) });
  says('M1', '几点开门', 2);
  await vi.waitFor(() => expect(sent.some((c) => c.path === '/v2/users/U1/messages' && c.body.msg_id === 'M1' && JSON.stringify(c.body).includes('九点开门'))).toBe(true));
});

it('断线后从断开的地方接着收', async () => {
  const before = FakeSocket.all.length;
  last().drop(4000);
  await vi.waitFor(() => expect(FakeSocket.all.length).toBe(before + 1), 5_000);
  await vi.waitFor(() => expect(last().got[0]).toEqual({ op: 6, d: { token: 'QQBot T', session_id: 'S1', seq: 2 } }));
  const { hearsTaps } = await import('@/adapters/qq/session');
  expect(await hearsTaps((await bots('qq', 'alice'))[0].id)).toBe(true);
});

it('同一个机器人再扫一次是换密钥，长连接用新的重连', async () => {
  const id = await begin();
  const before = FakeSocket.all.length;
  scan.callbacks.onSuccess([{ appId: '1001', appSecret: 'new-secret' }]);
  expect((await ask(id)).state).toBe('done');
  const all = await bots('qq', 'alice');
  expect(all.map((b) => b.config.appSecret)).toEqual(['new-secret']);
  await vi.waitFor(() => expect(FakeSocket.all.length).toBe(before + 1));
});

it('手动填写时核对密钥；填已经接好的机器人不会多出一个', async () => {
  const { POST } = await import('@/app/api/adapters/[platform]/bots/route');
  const add = (appSecret: string) =>
    POST(new NextRequest('http://x', { method: 'POST', body: JSON.stringify({ name: '', config: { appId: ' 1001 ', appSecret } }) }), { params: Promise.resolve({ platform: 'qq' }) });
  const wrong = await add('wrong');
  expect([wrong.status, (await wrong.json()).error]).toEqual([400, expect.stringContaining('AppSecret')]);
  expect((await add('third-secret')).status).toBe(200);
  expect((await bots('qq', 'alice')).map((b) => b.config.appSecret)).toEqual(['third-secret']);
});

it('对方没有回应、也不通知断开时，自己重新连', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout'] });
  try {
    last().drop(4000);
    await vi.advanceTimersByTimeAsync(10_000);
    const dead = last();
    dead.close = () => {};
    const before = FakeSocket.all.length;
    await vi.advanceTimersByTimeAsync(150_000);
    expect(FakeSocket.all.length).toBeGreaterThan(before);
  } finally {
    vi.useRealTimers();
  }
});

it('停用或删除后断开连接', async () => {
  const [bot] = await bots('qq', 'alice');
  const socket = last();
  const { removeBot } = await import('@/lib/bots/remove-bot');
  await removeBot(bot);
  expect(socket.readyState).toBe(3);
});

it('没扫成时可以重新开始；不是一直运行的服务器上没有扫码', async () => {
  const id = await begin();
  scan.callbacks.onFailure(new Error('x'));
  expect(await ask(id)).toEqual({ state: 'failed' });
  vi.stubEnv('LONG_RUNNING', '');
  expect((await route.POST()).status).toBe(404);
  const { listAddBotPlatforms } = await import('@/lib/bots/add-bot-platforms');
  expect((await listAddBotPlatforms({ permissions: [] })).find((p) => p.platform === 'qq')).toMatchObject({ scan: false, guide: expect.anything() });
});
