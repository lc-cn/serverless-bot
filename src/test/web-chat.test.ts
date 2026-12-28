import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { inkOn, isOpenNow, WebChatSchema } from '@/lib/webchat/look';
import type { WebMessage } from '@/lib/webchat/messages';
import { SYSTEM_ROLES } from '@/types/auth';

/** 网页聊天：接入、访客收发消息、主人回复和改外观都走真实接口 */

const background = vi.hoisted(() => [] as Promise<unknown>[]);
const dnsAnswer = vi.hoisted(() => ({ value: null as { cname: string } | { cname: null; hasAddress: boolean } | null }));
vi.mock('@/lib/webchat/cname', () => ({ lookupCname: async () => dnsAnswer.value }));
const who = vi.hoisted(() => ({ id: 'alice' }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void background.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: who.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-web-'));
let api: Record<'session' | 'messages' | 'images' | 'picture' | 'config' | 'look' | 'settings' | 'replies' | 'send' | 'create' | 'webhook', any>;
let botId = '';
let otherBot = '';

const at = (id = botId) => ({ params: Promise.resolve({ bot_id: id }) });
const json = (body: unknown, token?: string, method = 'POST') => new NextRequest('http://bot.test/x', { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) });
const settle = async () => {
  while (background.length) await Promise.all(background.splice(0));
};
const visit = async (id = botId): Promise<string> => (await (await api.session.POST(json({}), at(id))).json()).token;
const say = async (token: string, text: string, more: object = {}, id = botId) => {
  const request = json({ id: crypto.randomUUID(), text, ...more }, token);
  request.headers.set('content-length', '100');
  const res: Response = await api.messages.POST(request, at(id));
  await settle();
  return res.status;
};
const hear = async (token: string, since = 0): Promise<WebMessage[]> => {
  const res = await api.messages.GET(new NextRequest(`http://bot.test/x?since=${since}`, { headers: { Authorization: `Bearer ${token}` } }), at());
  return (await res.json()).messages;
};
const add = async (name: string): Promise<string> => {
  const res = await api.create.POST(json({ name, config: {} }), { params: Promise.resolve({ platform: 'web' }) });
  return (await res.json()).bot.id;
};

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) {
    await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', '${id}', 1, '2026-01-01', '2026-01-01')`);
  }
  api = {
    session: await import('@/app/api/webchat/[bot_id]/session/route'),
    messages: await import('@/app/api/webchat/[bot_id]/messages/route'),
    images: await import('@/app/api/webchat/[bot_id]/images/route'),
    picture: await import('@/app/api/webchat/[bot_id]/images/[id]/route'),
    config: await import('@/app/api/webchat/[bot_id]/config/route'),
    look: await import('@/app/api/bots/[bot_id]/web-chat/route'),
    settings: await import('@/app/api/bots/[bot_id]/settings/route'),
    replies: await import('@/app/api/bots/[bot_id]/replies/route'),
    send: await import('@/app/api/chat/send/route'),
    create: await import('@/app/api/adapters/[platform]/bots/route'),
    webhook: await import('@/app/api/webhook/[platform]/[bot_id]/route'),
  };
  botId = await add('麦田面包店');
  otherBot = await add('别的店');
  const res = await api.replies.POST(json({ reply: { kind: 'text', texts: ['您好'], extras: { buttons: [{ text: '营业时间' }] } } }), at());
  expect(JSON.stringify(await res.json())).not.toContain('error');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('访客说话后收到带按钮的回复，只看得到自己的对话', async () => {
  const [mine, other] = [await visit(), await visit()];
  expect(await say(mine, '在吗')).toBe(200);
  const messages = await hear(mine);
  expect(messages.map((m) => [m.by, m.text])).toEqual([['visitor', '在吗'], ['bot', '您好']]);
  expect(messages[1].buttons).toEqual([{ text: '营业时间' }]);
  expect(await hear(other)).toEqual([]);
  // 只取新的
  expect(await hear(mine, messages[1].at + 1)).toEqual([]);
});

it('同一条消息重发只回一次', async () => {
  const token = await visit();
  const id = crypto.randomUUID();
  await say(token, '在吗', { id });
  await say(token, '在吗', { id });
  expect((await hear(token)).map((m) => m.by)).toEqual(['visitor', 'bot']);
});

it('假的凭证、别的机器人的凭证、没有签名的推送都不认', async () => {
  const token = await visit();
  const [id, signature] = token.split('.');
  for (const bad of ['', 'x', id, `${id}.`, `w${'0'.repeat(24)}.${signature}`, `${token}.x`, await visit(otherBot)]) {
    expect(await say(bad, '在吗')).toBe(401);
  }
  const push = (platformBot: string, headers = {}) =>
    api.webhook.POST(new NextRequest('http://bot.test/x', { method: 'POST', headers, body: JSON.stringify({ botId, id: crypto.randomUUID(), visitorId: id, text: '在吗', at: Date.now() }) }), {
      params: Promise.resolve({ platform: 'web', bot_id: platformBot }),
    });
  expect((await push(botId)).status).toBe(401);
  expect((await push(botId, { 'x-webchat-signature': 'x' })).status).toBe(401);
  expect(await hear(token)).toEqual([]);
});

it('主人在控制台回复，访客看得到是人回的；机器人先停下', async () => {
  const token = await visit();
  await say(token, '在吗');
  const res = await api.send.POST(json({ bot_id: botId, peer_type: 'contact', peer_id: token.split('.')[0], text: '我是店长' }));
  expect(res.status).toBe(200);
  await say(token, '好的');
  expect((await hear(token)).map((m) => [m.by, m.text])).toEqual([['visitor', '在吗'], ['bot', '您好'], ['person', '我是店长'], ['visitor', '好的']]);
});

it('发图片：只收 JPEG，自己刷新后还看得到；关掉以后不收', async () => {
  const token = await visit();
  const upload = async (bytes: number[]) => {
    const body = new Uint8Array(bytes);
    const res: Response = await api.images.POST(new NextRequest('http://bot.test/x', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-length': String(body.length) }, body }), at());
    return { status: res.status, body: await res.json() };
  };
  expect((await upload([1, 2, 3])).status).toBe(400);
  const { status, body } = await upload([0xff, 0xd8, 0xff, 0]);
  expect(status).toBe(200);
  expect(await say(token, '', { image: body.id })).toBe(200);
  const [mine] = await hear(token);
  expect(mine).toMatchObject({ by: 'visitor', text: '', images: [body.url] });
  const get = (bot: string) => api.picture.GET(new Request('http://x'), { params: Promise.resolve({ bot_id: bot, id: body.id }) });
  expect((await get(botId)).status).toBe(200);
  expect((await get(otherBot)).status).toBe(404);

  const { webChat } = await (await api.look.GET(json({}), at())).json();
  await api.look.PUT(json({ welcome: '', webChat: { ...webChat, allowImages: false } }, undefined, 'PUT'), at());
  expect((await upload([0xff, 0xd8, 0xff, 0])).status).toBe(400);
  expect(await say(token, '', { image: body.id })).toBe(400);
});

it('改外观和欢迎语；改别的设置不会把它们盖掉；别人改不了', async () => {
  const webChat = WebChatSchema.parse({ color: '#c2410c', teaser: '有问题问我', phone: '10086' });
  expect((await api.look.PUT(json({ welcome: '你好', webChat }, undefined, 'PUT'), at())).status).toBe(200);
  const { settings } = await (await api.settings.GET(json({}), at())).json();
  const stale = { ...settings, welcome: '旧的', webChat: { ...webChat, color: '#000000' }, failureReply: '稍后再说' };
  expect((await api.settings.PUT(json(stale, undefined, 'PUT'), at())).status).toBe(200);
  expect(await (await api.look.GET(json({}), at())).json()).toEqual({ welcome: '你好', webChat });

  const config = await (await api.config.GET(new Request('http://x'), at())).json();
  expect(config).toMatchObject({ color: '#c2410c', teaser: '有问题问我', title: '麦田面包店' });
  expect(JSON.stringify(config)).not.toContain('稍后再说');

  for (const bad of [{ website: 'javascript:alert(1)' }, { color: 'red;}' }, { logo: '../x' }]) {
    expect((await api.look.PUT(json({ welcome: '', webChat: { ...webChat, ...bad } }, undefined, 'PUT'), at())).status).toBe(400);
  }
  who.id = 'bob';
  expect((await api.look.PUT(json({ welcome: '', webChat }, undefined, 'PUT'), at())).status).toBeGreaterThanOrEqual(403);
  who.id = 'alice';
});

it('一个访客一分钟最多说 20 句', async () => {
  const token = await visit(otherBot);
  const results = [];
  for (let i = 0; i < 21; i++) results.push(await say(token, '在吗', {}, otherBot));
  expect(results.filter((x) => x === 200)).toHaveLength(20);
  expect(results.at(-1)).toBe(429);
  // 一直发的人只挡住自己
  for (let i = 0; i < 300; i++) await say(token, '在吗', {}, otherBot);
  expect(await say(await visit(otherBot), '在吗', {}, otherBot)).toBe(200);
});

it('存不进去时：访客的话不算收到，可以重发；回复没存上时补一句道歉', async () => {
  const { db } = await import('@/lib/data-layer');
  const { updateBotSettings } = await import('@/lib/bots/bot-settings');
  await updateBotSettings(botId, (old) => ({ ...old, failureReply: '稍后再说' }));
  const execute = db.execute.bind(db);
  /** 第 n 次写进聊天记录时出错 */
  const failAt = (n: number) => {
    const spy = vi.spyOn(db, 'execute');
    spy.mockImplementation(async (sql, params) => {
      if (/INTO messages/.test(sql) && --n === 0) throw new Error('db is down');
      return execute(sql, params);
    });
    return spy;
  };
  const token = await visit();
  const id = crypto.randomUUID();
  let spy = failAt(1);
  expect(await say(token, '在吗', { id })).toBe(500);
  spy.mockRestore();
  expect(await say(token, '在吗', { id })).toBe(200);
  expect((await hear(token)).map((m) => m.text)).toEqual(['在吗', '您好']);

  const other = await visit();
  // 访客的话存两次（第二次按编号跳过），第三次是回复
  spy = failAt(3);
  await say(other, '在吗');
  spy.mockRestore();
  expect((await hear(other)).map((m) => m.text)).toEqual(['在吗', '稍后再说']);
});

it('几张图都显示；别的网站的图片地址不改', async () => {
  const { saveWebReply } = await import('@/lib/webchat/messages');
  const token = await visit();
  await saveWebReply(botId, token.split('.')[0], [{ type: 'image', data: { url: 'https://cdn.test/api/a.png' } }, { type: 'image', data: { url: 'https://bot.test/api/reply-images/b.jpg' } }, { type: 'at', data: { userId: '1', name: '小李' } }], 'bot');
  expect(await hear(token)).toMatchObject([{ text: '@小李', images: ['https://cdn.test/api/a.png', '/api/reply-images/b.jpg'] }]);
});

it('营业时间按商家的时区算，能开到第二天；颜色太浅时用深色字', () => {
  const hours = { days: [5], from: '18:00', to: '02:00', timezone: 'Asia/Shanghai' };
  const time = (iso: string) => isOpenNow(hours, Date.parse(iso));
  expect(time('2026-12-25T17:59:00+08:00')).toBe(false);
  expect(time('2026-12-25T18:00:00+08:00')).toBe(true);
  expect(time('2026-12-26T01:59:00+08:00')).toBe(true);
  expect(time('2026-12-26T18:30:00+08:00')).toBe(false);
  expect(isOpenNow(undefined)).toBeNull();
  expect(inkOn('#0b7c8e')).toBe('#ffffff');
  expect(inkOn('#ffd400')).toBe('#111827');
});

it('自己的域名：解析指到这个机器人才算数，谁先填都抢不走', async () => {
  const route = await import('@/app/api/bots/[bot_id]/web-chat/domain/route');
  const list = await import('@/app/api/internal/web-chat-domains/route');
  const { botOfDomain, cleanDomain } = await import('@/lib/webchat/domain');
  const call = async (method: 'GET' | 'PUT' | 'POST', id = botId, domain = '') => {
    const res = await route[method](method === 'GET' ? new NextRequest('http://bot.test/x') : json({ domain }, undefined, method), at(id));
    return { status: res.status, ...(await res.json()) };
  };
  const domains = async (secret = 'tick') => (await list.GET(new Request('http://bot.test/x', { headers: { 'x-cron-tick-secret': secret } }))).text();

  expect(await call('GET')).toMatchObject({ target: null });
  expect((await call('PUT', botId, 'chat.shop.com')).status).toBe(404);

  vi.stubEnv('CRON_TICK_SECRET', 'tick');
  vi.stubEnv('WEB_CHAT_CNAME_BASE', 'c.bot.test');
  expect(cleanDomain(' HTTPS://Chat.Shop.com/a?b ')).toBe('chat.shop.com');
  expect(cleanDomain('客服.商店.com')).toBe('xn--ubtq9x.xn--czrs0t.com');
  for (const bad of ['shop.com', '10.0.0.1', '[::1]', 'a.bot.test', 'x.c.bot.test', 'a_b.shop.com', 'chat.shop.com;x', `${'a'.repeat(38)}.shop.com`, '']) expect(cleanDomain(bad), bad).toBeNull();

  dnsAnswer.value = { cname: null, hasAddress: false };
  const mine = await call('PUT', botId, 'chat.shop.com');
  const theirs = await call('PUT', otherBot, 'chat.shop.com');
  expect(mine).toMatchObject({ status: 200, saved: { domain: 'chat.shop.com', verified: false } });
  expect(mine.target).toMatch(/^[0-9a-f]{20}\.c\.bot\.test$/);
  expect(mine.target).not.toBe(theirs.target);
  expect([await botOfDomain('chat.shop.com'), await domains()]).toEqual([null, 'end\n']);

  expect((await call('POST')).saved).toMatchObject({ verified: false, problem: { kind: 'missing' } });
  dnsAnswer.value = { cname: null, hasAddress: true };
  expect((await call('POST')).saved.problem).toEqual({ kind: 'proxied' });
  dnsAnswer.value = { cname: theirs.target };
  expect((await call('POST')).saved).toMatchObject({ verified: false, problem: { kind: 'elsewhere', found: theirs.target } });
  expect((await call('POST', otherBot)).saved.verified).toBe(true);
  expect(await botOfDomain('chat.shop.com')).toBe(otherBot);
  dnsAnswer.value = { cname: mine.target };
  expect((await call('POST')).saved.verified).toBe(true);
  expect([await botOfDomain('CHAT.shop.com'), await domains(), await domains('no')]).toEqual([botId, 'chat.shop.com\nend\n', 'Unauthorized\n']);
  expect((await call('GET', otherBot)).saved.verified).toBe(false);
  expect(await (await api.config.GET(new Request('http://bot.test/x'), at())).json()).toMatchObject({ domain: 'chat.shop.com' });

  // 一时查不到不算改走；确实没有这条记录了才停用
  dnsAnswer.value = null;
  expect((await call('POST')).saved.verified).toBe(true);
  dnsAnswer.value = { cname: null, hasAddress: false };
  expect((await call('POST')).saved.verified).toBe(false);

  expect((await call('PUT')).saved).toBeNull();
  expect([await botOfDomain('chat.shop.com'), await domains()]).toEqual([null, 'end\n']);
});
