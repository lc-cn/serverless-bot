import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 打开 Discord 的长连接，从频道收到普通消息并回复。只替换 Discord 的接口和连接 */

const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void background.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-discord-live-'));
type Call = { method: string; path: string; body: any };
let calls: Call[] = [];
const app = { id: 'APP', name: '小店', verify_key: 'K', flags: 1 << 13, bot: { username: 'shop' }, approximate_guild_count: 1, interactions_endpoint_url: 'https://bot.test/api/webhook/discord/d1', event_webhooks_url: 'https://bot.test/api/webhook/discord/d1', event_webhooks_status: 2 };
let allowFlags = true;
let remaining = 900;
let delivering = 0;
let most = 0;
let noQuote = false;
let failing = '';
let hold: Promise<void> | null = null;
const guild = {
  owner_id: '1',
  system_channel_id: '300',
  roles: [
    { id: '100', name: '@everyone', permissions: '0' },
    { id: '51', name: '店员', permissions: String(1 << 5) },
    { id: '52', name: '小店', permissions: '0', tags: { bot_id: '999' } },
  ],
};

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  static refuse: number[] = [];
  static dead = '';
  readyState = 1;
  got: any[] = [];
  closed?: number;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    if (FakeSocket.dead && url.includes(FakeSocket.dead)) setTimeout(() => this.drop(1006));
    else setTimeout(() => this.push({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }
  push = (payload: object) => this.onmessage?.({ data: JSON.stringify(payload) });
  send(data: string) {
    const payload = JSON.parse(data);
    this.got.push(payload);
    if (payload.op === 2) {
      const code = FakeSocket.refuse.shift();
      setTimeout(() => (code ? this.drop(code) : this.push({ op: 0, t: 'READY', s: 1, d: { session_id: 'S1', resume_gateway_url: 'wss://resume.test', user: { id: '999' } } })));
    } else if (payload.op === 6) setTimeout(() => this.push({ op: 0, t: 'RESUMED', s: payload.d.seq, d: {} }));
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  close(code: number) {
    this.closed = code;
    if (this.readyState === 1) this.drop(code);
  }
}
const last = () => FakeSocket.all.at(-1)!;
let seq = 1;
let n = 500;
const says = (content: string, x: object = {}, bot = last()) =>
  bot.push({ op: 0, t: 'MESSAGE_CREATE', s: ++seq, d: { id: String(++n), type: 0, channel_id: '200', guild_id: '100', content, author: { id: '7', username: 'amy', global_name: 'Amy' }, member: { roles: [] }, mentions: [], timestamp: new Date().toISOString(), embeds: [{ title: '很长' }], ...x } });
const me = { id: '999', username: 'shop', bot: true };
const posted = (path = '/channels/200/messages') => calls.filter((c) => c.method === 'POST' && c.path === path).map((c) => c.body);
const quiet = async () => {
  await new Promise((r) => setTimeout(r, 60));
  await vi.waitFor(() => expect(delivering).toBe(0), 5_000);
};

const params = (bot_id = 'd1') => ({ params: Promise.resolve({ platform: 'discord', bot_id }) });
let connection: typeof import('@/app/api/adapters/[platform]/bots/[bot_id]/connection/route');
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let data: typeof import('@/lib/persistence/data');
let settings: typeof import('@/lib/bots/bot-settings');
const turn = async (live: boolean, id = 'd1') => (await connection.PATCH(new NextRequest('http://x', { method: 'PATCH', body: JSON.stringify({ live }) }), params(id))).json();
const status = async () => (await (await connection.GET(new NextRequest('http://x'), params())).json()).connection.live;
const bot = (id: string, token: string) => ({ id, platform: 'discord', name: '小店', enabled: true, ownerId: 'alice', config: { token, publicKey: 'K' }, createdAt: 1, updatedAt: 1 });

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('LONG_RUNNING', '1');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === '127.0.0.1') {
      if (failing && String(init.body).includes(failing)) return new Response(null, { status: 503 });
      most = Math.max(most, ++delivering);
      await hold;
      const res = await webhook(new NextRequest(url, { method: 'POST', headers: init.headers, body: init.body as string }), params(pathname.split('/').pop()!));
      while (background.length) await Promise.all(background.splice(0));
      delivering--;
      return res;
    }
    const path = pathname.replace('/api/v10', '');
    const call = { method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    if (path === '/applications/@me') {
      if (call.method === 'PATCH' && call.body.flags !== undefined) {
        if (!allowFlags) return Response.json({ message: 'Invalid Form Body' }, { status: 400 });
        app.flags = call.body.flags;
      }
      return Response.json(app);
    }
    if (path === '/gateway/bot') return Response.json({ url: 'wss://gateway.test', session_start_limit: { remaining } });
    if (path === '/guilds/100') return Response.json(guild);
    if (path === '/channels/200' || path === '/channels/300') return Response.json({ name: path.endsWith('200') ? '售前' : '大厅', guild_id: '100' });
    if (noQuote && call.body?.message_reference) return Response.json({ message: 'Cannot reply without permission to read message history' }, { status: 400 });
    if (path.endsWith('/typing') || call.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ id: String(9000 + calls.length) });
  });
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')`);
  data = await import('@/lib/persistence/data');
  settings = await import('@/lib/bots/bot-settings');
  connection = await import('@/app/api/adapters/[platform]/bots/[bot_id]/connection/route');
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  await data.saveBot(bot('d1', 'ME.a.b'));
  await data.saveBot(bot('d2', 'ME.c.d'));
  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  await POST(new NextRequest('http://t', { method: 'POST', body: JSON.stringify({ reply: { kind: 'text', texts: ['九点开门'] } }) }), { params: Promise.resolve({ bot_id: 'd1' }) });
});
beforeEach(() => {
  calls = [];
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('没打开时不连接；打开后开好权限、连上，群里默认不插话', async () => {
  const { syncDiscordSockets } = await import('@/lib/bots/discord-socket');
  await syncDiscordSockets();
  expect(FakeSocket.all).toHaveLength(0);
  expect(await status()).toEqual({ can: true, on: false, hears: false, members: false });

  const { connection: now } = await turn(true);
  expect(now.live).toEqual({ can: true, on: true, state: 'connected', hears: true, members: true });
  // 原来开着的权限不能关掉
  expect(app.flags).toBe((1 << 13) | (1 << 15) | (1 << 19));
  expect(last().url).toBe('wss://gateway.test/?v=10&encoding=json');
  expect(last().got[0]).toMatchObject({ op: 2, d: { token: 'ME.a.b', intents: (1 << 1) | (1 << 9) | (1 << 12) | (1 << 15) } });
  expect((await settings.getBotSettings('d1')).groupMentionOnly).toBe(true);
  // 不让浏览器看到 Token
  expect(JSON.stringify(now)).not.toContain('ME.a.b');
});

it('同一个机器人不能在两处都打开', async () => {
  expect((await turn(true, 'd2')).error).toContain('另一处');
  expect(FakeSocket.all).toHaveLength(1);
});

it('频道里 @ 它才回，引用对方的话；闲聊记下但不插话；机器人说的不理', async () => {
  says('有人吗');
  says('<@999> 几点开门', { mentions: [me] });
  says('广告', { author: { id: '8', username: 'x', bot: true } });
  says('', {});
  await vi.waitFor(() => expect(posted()).toHaveLength(1), 5_000);
  await quiet();
  expect(posted()).toHaveLength(1);
  expect(posted()[0]).toMatchObject({ content: '九点开门', message_reference: { fail_if_not_exists: false }, allowed_mentions: { parse: ['users'], replied_user: true } });
  expect(posted()[0].components).toBeUndefined();
  const { getChatStore } = await import('@/lib/persistence');
  expect(JSON.stringify(await getChatStore().listMessages({ platform: 'discord', botId: 'd1', peerId: '200', peerType: 'group', limit: 20 }))).toContain('有人吗');
});

it('@ 同名身份组、回复它的话也算；私信直接回', async () => {
  says('<@&52> 在吗', { mention_roles: ['52'] });
  await vi.waitFor(() => expect(posted()).toHaveLength(1), 5_000);
  says('那周末呢', { type: 19, referenced_message: { id: '88', channel_id: '200', content: '九点开门', author: me } });
  await vi.waitFor(() => expect(posted()).toHaveLength(2), 5_000);
  says('你好', { guild_id: undefined, member: undefined, channel_id: '400' });
  await vi.waitFor(() => expect(posted('/channels/400/messages')).toHaveLength(1), 5_000);
  expect(posted('/channels/400/messages')[0].message_reference).toBeUndefined();
});

it('停用的再启用、换 Token 时，也不能让同一个机器人连两次；表单改不了怎么接收', async () => {
  const { PUT } = await import('@/app/api/adapters/[platform]/bots/[bot_id]/route');
  const put = async (id: string, body: object) => (await PUT(new NextRequest('http://x', { method: 'PUT', body: JSON.stringify(body) }), params(id))).status;
  const saved = async () => (await data.getBot('d2'))!;
  await put('d2', { config: { receive: 'socket' } });
  expect((await saved()).config.receive).toBeUndefined();
  await data.updateBot({ ...(await saved()), enabled: false, config: { ...(await saved()).config, receive: 'socket' } });
  expect(await put('d2', { enabled: true })).toBe(400);
  expect((await saved()).enabled).toBe(false);
  expect(FakeSocket.all).toHaveLength(1);
});

it('不能引用时直接回', async () => {
  noQuote = true;
  says('<@999> 在吗', { mentions: [me] });
  await vi.waitFor(() => expect(posted()).toHaveLength(2), 5_000);
  noQuote = false;
  expect(posted()[1]).toMatchObject({ content: '九点开门' });
  expect(posted()[1].message_reference).toBeUndefined();
});

it('变成统一的事件：谁说的、是不是管理员、提到谁、引用和附件', async () => {
  const { DiscordAdapter } = await import('@/adapters/discord');
  const adapter = new DiscordAdapter();
  const real = adapter.createBot(bot('d1', 'ME.a.b') as any);
  const read = async (t: string, d: object) => {
    const event = (await adapter.parseEvent('d1', { op: 0, t, s: 5, me: '999', d }, {})) as any;
    if (event) await real.completeEvent(event);
    return event;
  };
  const base = { id: '1', type: 0, channel_id: '200', guild_id: '100', author: { id: '7', username: 'amy', global_name: 'Amy' } };
  const staff = await read('MESSAGE_CREATE', {
    ...base,
    content: '<@999> <@&52> 看下 <@9> <:ok:123>',
    member: { nick: '阿美', roles: ['51'] },
    mentions: [me, { id: '9', username: 'bob' }],
    attachments: [{ id: 'a', url: 'https://cdn.test/a.png', content_type: 'image/png' }, { id: 'v', url: 'https://cdn.test/v.ogg', content_type: 'audio/ogg' }],
    referenced_message: { id: '88', channel_id: '200', content: '这款 199', attachments: [{ id: 'q', url: 'https://cdn.test/q.png', content_type: 'image/png' }] },
  });
  expect(staff).toMatchObject({ rawContent: '看下 @bob :ok:', targetId: '9', groupId: '200', groupName: '售前', guildId: '100', sender: { userId: '7', fullName: '阿美', role: 'admin' } });
  expect(staff.content.map((s: any) => [s.type, s.data.quoted, s.data.text])).toEqual([['reply', undefined, '这款 199'], ['image', true, undefined], ['text', undefined, '看下 @bob :ok:'], ['image', undefined, undefined], ['audio', undefined, undefined]]);
  expect((await read('MESSAGE_CREATE', { ...base, content: 'x', author: { id: '1', username: 'boss' } })).sender.role).toBe('owner');
  expect((await read('MESSAGE_CREATE', { ...base, content: '', message_snapshots: [{ message: { content: '转来的' } }] })).rawContent).toBe('转来的');
  expect(await read('MESSAGE_CREATE', { ...base, type: 7, content: '' })).toBeNull();
  expect(await real.recallMessage('1', staff)).toBe(true);
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/channels/200/messages/1' });

  const joined = await read('GUILD_MEMBER_ADD', { guild_id: '100', joined_at: 'T', user: { id: '7', username: 'amy' } });
  expect(joined).toMatchObject({ happening: 'join', groupId: '300', groupName: '大厅', sender: { userId: '7' } });
  const { system_channel_id } = guild;
  guild.system_channel_id = null as any;
  expect((await adapter.createBot(bot('x', 'ME.a.b') as any).completeEvent(joined), joined.happening)).toBeUndefined();
  guild.system_channel_id = system_channel_id;
  expect(await read('GUILD_MEMBER_ADD', { guild_id: '100', user: { ...me } })).toBeNull();
});

it('接收地址只认用 Token 签过名的，过期的不要', async () => {
  const { signGateway } = await import('@/adapters/discord/gateway');
  const body = JSON.stringify({ op: 0, t: 'MESSAGE_CREATE', s: 1, me: '999', d: { id: '1', channel_id: '200', content: 'x', author: { id: '7' } } });
  const send = async (token: string, at: number) => {
    const timestamp = String(Math.floor(at / 1000));
    return (await webhook(new NextRequest('http://x', { method: 'POST', headers: { 'x-gateway-timestamp': timestamp, 'x-gateway-signature': signGateway(token, timestamp, body) }, body }), params())).status;
  };
  expect(await send('wrong', Date.now())).toBe(401);
  expect(await send('ME.a.b', Date.now() - 600_000)).toBe(401);
  expect(await send('ME.a.b', Date.now())).toBe(204);
});

it('断线后到 Discord 给的地址接着收；会话作废时重新登录', async () => {
  last().drop(1006);
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(2), 5_000);
  await vi.waitFor(() => expect(last().got[0]).toEqual({ op: 6, d: { token: 'ME.a.b', session_id: 'S1', seq } }));
  expect(last().url).toBe('wss://resume.test/?v=10&encoding=json');
  // 接着收的时候也要认得自己
  says('<@999> 在吗', { mentions: [me] });
  await vi.waitFor(() => expect(posted()).toHaveLength(1), 5_000);
  last().push({ op: 9, d: false });
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(3), 9_000);
  await vi.waitFor(() => expect(last().got[0].op).toBe(2));
  await vi.waitFor(async () => expect((await status()).state).toBe('connected'));
}, 20_000);

it('接着收的地址一直连不上时，换回总地址', async () => {
  // 上一个测试里已经断过两次，这是第三次
  FakeSocket.dead = 'resume.test';
  const before = FakeSocket.all.length;
  last().drop(1006);
  await vi.waitFor(() => {
    expect(FakeSocket.all.length).toBeGreaterThan(before);
    expect(last().url).toContain('gateway.test');
  }, 25_000);
  await vi.waitFor(() => expect(last().got[0]?.op).toBe(6));
  FakeSocket.dead = '';
  await vi.waitFor(async () => expect((await status()).state).toBe('connected'));
}, 30_000);

it('消息多时排队：最多同时处理四条，同一个频道一条一条来，太多时先丢闲聊', async () => {
  let go = () => {};
  hold = new Promise((r) => (go = r));
  most = 0;
  const first = seq;
  says('<@999> 先问的', { mentions: [me], channel_id: '200' });
  for (let i = 0; i < 260; i++) says(`闲聊${i}`, { channel_id: String(600 + (i % 8)) });
  says('<@999> 后问的', { mentions: [me], channel_id: '200' });
  await new Promise((r) => setTimeout(r, 50));
  expect(delivering).toBe(4);
  // 还没处理完时重启，要从没处理的那条接着收
  const { getKvRedis } = await import('@/lib/data-layer');
  const { discordSessionKey } = await import('@/lib/bots/discord-socket');
  last().push({ op: 0, t: 'RESUMED', s: seq, d: {} });
  await vi.waitFor(async () => expect((await getKvRedis().get<{ seq: number }>(discordSessionKey('d1')))?.seq).toBe(first), 2_000);
  hold = null;
  go();
  await vi.waitFor(() => expect(posted()).toHaveLength(2), 15_000);
  await quiet();
  expect(most).toBe(4);
}, 25_000);

it('有一条暂时处理不了时，不挡住同一个频道后面的', async () => {
  failing = '卡住的';
  says('<@999> 卡住的', { mentions: [me] });
  says('<@999> 后面的', { mentions: [me] });
  await vi.waitFor(() => expect(posted()).toHaveLength(1), 5_000);
  failing = '';
});

it('没能开好的权限说出来；主人开好后重新登录', async () => {
  await turn(false);
  expect(last().closed).toBe(1000);
  expect((await data.getBotsByPlatform('discord')).find((b) => b.id === 'd1')!.config.receive).toBeUndefined();
  app.flags = 0;
  allowFlags = false;
  const before = FakeSocket.all.length;
  expect((await turn(true)).connection.live).toMatchObject({ state: 'connected', hears: false, members: false });
  expect(FakeSocket.all).toHaveLength(before + 1);
  // 关掉以后原来的会话作废，要重新登录
  expect(last().got[0]).toMatchObject({ op: 2, d: { intents: (1 << 9) | (1 << 12) } });
  app.flags = (1 << 15) | (1 << 19);
  await status();
  await vi.waitFor(() => expect(last().got[0]?.d.intents).toBe((1 << 1) | (1 << 9) | (1 << 12) | (1 << 15)));
  expect(FakeSocket.all).toHaveLength(before + 2);
  allowFlags = true;
});

it('Discord 说权限不够时少要一些；Token 不对时不再重试；登录次数快用完时等一等', async () => {
  await turn(false);
  FakeSocket.refuse = [4014];
  // 标记开着也没用，以真正拿到的为准
  expect((await turn(true)).connection.live).toMatchObject({ state: 'connected', hears: false, members: false });
  expect(last().got[0].d.intents).toBe((1 << 9) | (1 << 12));
  await turn(false);
  FakeSocket.refuse = [4004];
  expect((await turn(true)).connection.live.state).toBe('refused');
  const tried = FakeSocket.all.length;
  await new Promise((r) => setTimeout(r, 2_500));
  expect(FakeSocket.all).toHaveLength(tried);
  // 再试一次
  expect((await turn(true)).connection.live.state).toBe('connected');
  await turn(false);
  remaining = 50;
  const count = FakeSocket.all.length;
  void turn(true);
  await new Promise((r) => setTimeout(r, 500));
  expect(FakeSocket.all).toHaveLength(count);
  remaining = 900;
}, 25_000);

it('删除机器人后断开', async () => {
  await vi.waitFor(async () => expect((await status()).state).toBe('connected'), 8_000);
  const { removeBot } = await import('@/lib/bots/remove-bot');
  await removeBot((await data.getBotsByPlatform('discord')).find((b) => b.id === 'd1')!);
  expect(last().readyState).toBe(3);
}, 12_000);
