import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 网站有新内容：只发新的，不漏不重，读不到要说，不给对方网站添麻烦 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-feeds-'));
const later = vi.hoisted(() => [] as (() => unknown)[]);
const site = vi.hoisted(() => ({ get: (_url: string, _headers: Record<string, string>): Response | Promise<Response> => new Response(''), reads: [] as string[] }));
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/notices/feed/config', async (original) => ({ ...(await original<object>()), FEED_READY: true, LISTS_READY: true }));
vi.mock('@/lib/net/safe-fetch', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (url: URL, init: { headers: Record<string, string> }) => {
    site.reads.push(String(url));
    return site.get(String(url), init.headers);
  },
}));

const OWNER = '900';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse('2027-01-04T01:00:00Z');
const FEED = 'https://a.test/feed.xml';
const PAGE = 'https://school.test/tzgg/';

let now = START;
let sent: { to: string; text: string }[] = [];
let db: typeof import('@/lib/data-layer').db;
let data: typeof import('@/lib/persistence/data');
let store: typeof import('@/lib/notices/store');
let tick: typeof import('@/app/api/internal/cron/tick/route').POST;
let create: typeof import('@/app/api/notices/route').POST;
let one: typeof import('@/app/api/notices/[id]/route');
let preview: typeof import('@/app/api/notices/feed-preview/route').POST;
let platform: typeof import('@/lib/platform-settings');
let settings: typeof import('@/lib/bots/bot-settings');

const req = (body: object = {}, method = 'POST') => new NextRequest('http://t/api', { method, body: JSON.stringify(body) });
const on = (id: string) => ({ params: Promise.resolve({ id }) });
const xml = (...items: (number | string)[]) => new Response(`<rss><channel><title>学校</title>${items.map((n) => `<item><title>第${n}号通知</title><link>https://a.test/${n}</link><guid>${n}</guid></item>`).join('')}</channel></rss>`, { headers: { 'content-type': 'application/rss+xml' } });
const html = (...items: number[]) => new Response(`<html><head><title>通知公告</title></head><body><ul class="news">${items.map((n) => `<li><a href="/info/${n}.htm">关于第${n}号事项的通知</a><i>2026-12-01</i></li>`).join('')}</ul></body></html>`, { headers: { 'content-type': 'text/html' } });
const toOthers = () => sent.filter((x) => x.to !== OWNER);
const toOwner = () => sent.filter((x) => x.to === OWNER);

/** 走过这么久，每半小时一次就够，到点的都会查 */
const pass = async (ms: number, step = 31 * MINUTE) => {
  const end = now + ms;
  while (now < end) {
    now = Math.min(end, now + step);
    vi.setSystemTime(now);
    await tick(new NextRequest('http://t/tick', { method: 'POST', headers: { 'x-cron-tick-secret': 'cron' } }));
    for (let run = later.shift(); run; run = later.shift()) await run();
  }
};
const look = async (url: string) => (await preview(req({ url }))).json();
const add = async (config: object, body: object = {}) => {
  const json = await (await create(req({ kind: 'feed', botId: 'tg', name: '学校通知', words: [], config, targets: [{ type: 'group', id: '1', name: '群1' }], ...body }))).json();
  expect(json, JSON.stringify(json)).toMatchObject({ success: true });
  return json.notice.id as string;
};
const feed = { url: FEED, source: FEED, at: 1 };
const problemOf = async (id: string) => (await store.listStates('alice')).get(id)?.problem;

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('CRON_TICK_SECRET', 'cron');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'alice@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  data = await import('@/lib/persistence/data');
  store = await import('@/lib/notices/store');
  platform = await import('@/lib/platform-settings');
  settings = await import('@/lib/bots/bot-settings');
  create = (await import('@/app/api/notices/route')).POST;
  one = await import('@/app/api/notices/[id]/route');
  preview = (await import('@/app/api/notices/feed-preview/route')).POST;
  tick = (await import('@/app/api/internal/cron/tick/route')).POST;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    sent.push({ to: String(body.chat_id), text: body.text });
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
});

const pause = (paused: boolean) => settings.saveBotSettings('tg', { ...settings.DEFAULT_BOT_SETTINGS, paused, notifyTo: { type: 'private', id: OWNER, name: '我' } });

beforeEach(async () => {
  // 每个测试隔一天，免得碰到上一个的限流
  now += 3 * DAY;
  vi.setSystemTime(now);
  sent = [];
  site.reads = [];
  later.length = 0;
  (globalThis as { __noticePace?: Map<string, unknown> }).__noticePace?.clear();
  for (const table of ['outgoing_targets', 'outgoing', 'notice_events', 'notice_state', 'notices', 'messages']) await db.execute(`DELETE FROM ${table}`);
  await data.saveBot({ id: 'tg', platform: 'telegram', name: '小助手', enabled: true, ownerId: 'alice', config: { accessToken: '9:t' }, createdAt: 1, updatedAt: 1 } as unknown as BotConfig);
  await pause(false);
  await platform.savePlatformSettings(platform.DEFAULT_PLATFORM_SETTINGS);
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('第一次只记不发，之后只发新的；一次多了写还有几条；没变化的不重复下载', async () => {
  let items = [2, 1];
  const conditional: (string | undefined)[] = [];
  site.get = (_url, headers) => {
    conditional.push(headers['If-None-Match']);
    return headers['If-None-Match'] === `"${items[0]}"` ? new Response(null, { status: 304 }) : new Response(xml(...items).body, { headers: { etag: `"${items[0]}"` } });
  };
  const id = await add(feed);
  await pass(2 * HOUR);
  expect(toOthers()).toEqual([]);
  expect(conditional.slice(0, 2)).toEqual([undefined, '"2"']);
  items = [3, 2, 1];
  await pass(HOUR);
  expect(toOthers().map((x) => x.text)).toEqual(['【学校通知】\n第3号通知\nhttps://a.test/3']);
  items = [10, 9, 8, 7, 6, 5, 4, 3];
  await pass(HOUR);
  expect(toOthers()).toHaveLength(2);
  expect(toOthers()[1].text).toMatch(/第10号[^]*第6号[^]*还有 2 条$/);
  expect(await problemOf(id)).toBeNull();
  // 大约半小时一次
  expect(site.reads.length).toBeLessThanOrEqual(9);
});

it('设了要有哪些字：超过五条时，合适的都算进还有几条', async () => {
  let items: string[] = ['旧'];
  site.get = () => xml(...items);
  await add(feed, { words: ['招生'] });
  await pass(HOUR);
  items = [...Array.from({ length: 7 }, (_, i) => `招生${i}`), ...Array.from({ length: 6 }, (_, i) => `食堂${i}`), '旧'].reverse();
  await pass(HOUR);
  expect(toOthers()).toHaveLength(1);
  expect(toOthers()[0].text).not.toContain('食堂');
  expect(toOthers()[0].text).toMatch(/还有 2 条$/);
});

it('存下来以后断了：不发第二遍，期间又多出来的也不漏', async () => {
  let items = [1];
  site.get = () => xml(...items);
  await add(feed);
  await pass(HOUR);
  items = [3, 2, 1];
  const execute = db.execute.bind(db);
  const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
    if (sql.includes('SET etag') && !sql.includes('generation = ?,')) throw new Error('crashed');
    return execute(sql, args);
  });
  await pass(40 * MINUTE);
  spy.mockRestore();
  expect(toOthers()).toHaveLength(1);
  items = [4, 3, 2, 1];
  await pass(2 * HOUR);
  expect(toOthers()).toHaveLength(2);
  expect(toOthers()[1].text).toBe('【学校通知】\n第4号通知\nhttps://a.test/4');
});

it('刚保存、刚重新打开后发的也发；以前的、时间不能信的不发', async () => {
  const dated = (...items: [string, number][]) => new Response(`<rss><channel><title>学校</title>${items.map(([t, at]) => `<item><title>${t}</title><link>https://a.test/${encodeURIComponent(t)}</link><guid>${t}</guid><pubDate>${new Date(at).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`, { headers: { 'content-type': 'application/rss+xml' } });
  const titles = () => toOthers().map((x) => x.text.split('\n')[1]);
  const run = async () => { for (let next = later.shift(); next; next = later.shift()) await next(); };
  const wait = (ms: number) => vi.setSystemTime((now += ms));
  const enable = async (id: string, enabled: boolean) => expect((await one.PATCH(req({ enabled }, 'PATCH'), on(id))).status).toBe(200);
  const old: [string, number] = ['旧', now - HOUR];
  site.get = () => dated(old);
  const { config } = (await look(FEED)).feed;
  // 看过以后、保存以前发的，主人没见过
  wait(MINUTE);
  const first: [string, number] = ['看过以后', now];
  site.get = () => dated(first, old);
  wait(MINUTE);
  const id = await add(config);
  // 不用等下一分钟
  await run();
  expect(titles()).toEqual(['看过以后']);

  // 关着时发的不补，打开以后发的要发；第一次没读到也不漏
  wait(HOUR);
  await enable(id, false);
  const off: [string, number] = ['关着时', now + MINUTE];
  wait(2 * MINUTE);
  site.get = () => new Response('', { status: 500 });
  await enable(id, true);
  await run();
  const reopened: [string, number] = ['打开后', now + MINUTE];
  wait(2 * MINUTE);
  site.get = () => dated(reopened, off, first, old);
  await pass(HOUR);
  expect(titles()).toEqual(['看过以后', '打开后']);

  // 机器人停用再恢复，恢复后、下次看之前发的要发
  await pause(true);
  await pass(HOUR, 5 * MINUTE);
  await pause(false);
  const resumed: [string, number] = ['恢复后', now + MINUTE];
  const paused: [string, number] = ['停用时', now - 30 * MINUTE];
  site.get = () => dated(resumed, paused, reopened, off);
  wait(2 * MINUTE);
  await pass(HOUR);
  expect(titles().slice(2)).toEqual(['恢复后']);

  // 每条都写成现在的时间
  await one.DELETE(req({}, 'DELETE'), on(id));
  site.get = () => dated(['甲', now], ['乙', now], ['丙', now]);
  const fake = (await look(FEED)).feed.config;
  wait(MINUTE);
  const faked = await add(fake);
  await run();
  expect(titles()).toHaveLength(3);
  await one.DELETE(req({}, 'DELETE'), on(faked));
  // 存下来以后断了，不发两遍
  const at = now;
  site.get = () => dated(old);
  const again = (await look(FEED)).feed.config;
  site.get = () => dated(['断了', at + MINUTE], old);
  wait(2 * MINUTE);
  const execute = db.execute.bind(db);
  const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
    if (sql.includes('SET etag') && !sql.includes('generation = ?,')) throw new Error('crashed');
    return execute(sql, args);
  });
  await add(again);
  await run();
  spy.mockRestore();
  await pass(2 * HOUR);
  expect(titles().slice(3)).toEqual(['断了']);
});

it('重新看一下网站，保存前已经发过的不再发一遍；时区不明的时间不信', async () => {
  const item = (t: string, when: string) => `<item><title>${t}</title><link>https://a.test/${t}</link><guid>${t}</guid><pubDate>${when}</pubDate></item>`;
  const dated = (...items: string[]) => new Response(`<rss><channel><title>A</title>${items.join('')}</channel></rss>`, { headers: { 'content-type': 'application/rss+xml' } });
  const gmt = (at: number) => new Date(at).toUTCString();
  const titles = () => toOthers().map((x) => x.text.split('\n')[1]);
  const run = async () => { for (let next = later.shift(); next; next = later.shift()) await next(); };
  const old = item('old', gmt(now - HOUR));
  site.get = () => dated(old);
  const id = await add((await look(FEED)).feed.config);
  await run();
  const again = (await look(FEED)).feed.config;
  const p = item('p', gmt(now + MINUTE));
  site.get = () => dated(p, old);
  await pass(40 * MINUTE, 10 * MINUTE);
  expect(titles()).toEqual(['p']);
  expect((await one.PATCH(req({ config: again }, 'PATCH'), on(id))).status).toBe(200);
  await run();
  expect(titles()).toEqual(['p']);
  await one.DELETE(req({}, 'DELETE'), on(id));

  // 北京时间没写时区，或者写成了 GMT：几个小时前的看起来像刚发的
  const start = now;
  for (const when of [(at: number) => gmt(at + 8 * HOUR), (at: number) => new Date(at + 8 * HOUR).toISOString().slice(0, 19).replace('T', ' ')]) {
    const shown = [item('new', when(start - HOUR)), item('mid', when(start - 8 * HOUR + 2 * MINUTE)), item('old', when(start - DAY))];
    site.get = () => dated(...shown);
    vi.setSystemTime((now = start));
    const { config } = (await look(FEED)).feed;
    vi.setSystemTime((now += 3 * MINUTE));
    await add(config);
    await run();
  }
  expect(titles()).toEqual(['p']);
});

it('管理员停掉再放开：停着时发的不补', async () => {
  let items = [1];
  site.get = () => xml(...items);
  const id = await add(feed);
  await pass(HOUR);
  await store.stopNotice(id, true);
  items = [2, 1];
  await pass(HOUR);
  await store.stopNotice(id, false);
  await pass(HOUR);
  expect(toOthers()).toEqual([]);
  items = [3, 2, 1];
  await pass(HOUR);
  expect(toOthers()).toHaveLength(1);
});

it('暂停期间的不攒着，恢复后从新的开始', async () => {
  let items = [1];
  site.get = () => xml(...items);
  await add(feed);
  await pass(HOUR);
  await pause(true);
  items = [2, 1];
  const before = site.reads.length;
  await pass(2 * HOUR);
  expect(site.reads.length).toBe(before);
  await pause(false);
  await pass(HOUR);
  items = [3, 2, 1];
  await pass(HOUR);
  expect(toOthers().map((x) => x.text)).toEqual(['【学校通知】\n第3号通知\nhttps://a.test/3']);
});

it('一天打不开才说，只说一次，之后少去几次；好了自己恢复，没漏下的照发', async () => {
  let down = false;
  let items = [1];
  site.get = () => (down ? new Response('', { status: 500 }) : xml(...items));
  const id = await add(feed);
  await pass(HOUR);
  down = true;
  await pass(20 * HOUR);
  expect(await problemOf(id)).toBeNull();
  await pass(10 * HOUR);
  expect(await problemOf(id)).toBe('已经一天打不开这个网站（HTTP 500）');
  const reads = site.reads.length;
  await pass(20 * HOUR);
  expect(site.reads.length - reads).toBeLessThanOrEqual(11);
  expect(toOwner()).toHaveLength(1);
  expect(toOwner()[0].text).toMatch(/自动消息「学校通知」现在收不到新内容[^]*一天打不开/);
  down = false;
  items = [2, 1];
  await pass(3 * HOUR);
  expect(await problemOf(id)).toBeNull();
  expect(toOthers()).toHaveLength(1);
});

it('不让读的很快就说；让等的到时间再去，别的消息也等', async () => {
  site.get = () => xml(1);
  const id = await add(feed);
  await pass(HOUR);
  site.get = () => new Response('', { status: 403 });
  await pass(3 * HOUR);
  expect(await problemOf(id)).toBe('网站不让我们读（HTTP 403）');
  // 两种问题轮着来，也只说一次
  let n = 0;
  site.get = () => new Response('', { status: n++ % 2 ? 403 : 500 });
  await pass(20 * HOUR);
  expect(toOwner()).toHaveLength(1);
  await one.DELETE(req({}, 'DELETE'), on(id));

  site.get = () => new Response('', { status: 429, headers: { 'retry-after': '18000' } });
  await add(feed);
  await add({ ...feed, source: `${FEED}?b`, url: `${FEED}?b` });
  const before = site.reads.length;
  await pass(4 * HOUR);
  expect(site.reads.length - before).toBe(1);
  expect(await look(FEED)).toMatchObject({ error: expect.stringContaining('等一会儿') });
  site.get = () => xml(1);
  await pass(3 * HOUR);
  expect(site.reads.length - before).toBeGreaterThan(2);
});

it('没有更新列表的网页：选一组，之后发新的；改版了先不发，问主人；重新确认后从新的开始', async () => {
  let items = [5, 4, 3, 2, 1];
  site.get = () => html(...items);
  const found = await look('school.test/tzgg/');
  expect(found).toMatchObject({ name: '通知公告', everyMinutes: 30 });
  expect(found.home).toBe(false);
  expect(found.lists[0]).toMatchObject({ count: 5, config: { url: PAGE, source: PAGE, sample: { title: '关于第5号事项的通知', url: 'https://school.test/info/5.htm' } } });
  const id = await add(found.lists[0].config);
  await pass(HOUR);
  items = [6, 5, 4, 3, 2];
  await pass(HOUR);
  expect(toOthers().map((x) => x.text)).toEqual(['【学校通知】\n关于第6号事项的通知\nhttps://school.test/info/6.htm']);
  items = [95, 94, 93, 92, 91];
  await pass(4 * HOUR);
  expect(toOthers()).toHaveLength(1);
  expect(await problemOf(id)).toContain('几乎全变了');
  expect(toOwner()).toHaveLength(1);
  vi.setSystemTime(now);
  const again = await look(PAGE);
  expect((await one.PATCH(req({ config: again.lists[0].config }, 'PATCH'), on(id))).status).toBe(200);
  expect(await problemOf(id)).toBeNull();
  await pass(HOUR);
  items = [96, 95, 94, 93, 92];
  await pass(HOUR);
  expect(toOthers()).toHaveLength(2);
  expect(toOthers()[1].text).toContain('第96号');
  // 原来的列表没了
  site.get = () => new Response('<html><body><p>维护中</p></body></html>', { headers: { 'content-type': 'text/html' } });
  await pass(4 * HOUR);
  expect(await problemOf(id)).toContain('找不到原来的更新列表');
});

it('网站一直让等的，两条都告诉主人；存的时候连着断两次也不漏', async () => {
  site.get = () => xml(1);
  const ids = [await add(feed), await add({ ...feed, url: `${FEED}?b`, source: `${FEED}?b` })];
  await pass(HOUR);
  site.get = () => new Response('', { status: 429, headers: { 'retry-after': '7200' } });
  await pass(2 * DAY);
  for (const id of ids) expect(await problemOf(id)).toContain('一直让我们等');
  for (const id of ids) await one.DELETE(req({}, 'DELETE'), on(id));

  let items = [1];
  site.get = () => xml(...items);
  const other = { ...feed, url: 'https://b.test/feed', source: 'https://b.test/feed' };
  await add(other);
  await pass(HOUR);
  sent = [];
  const execute = db.execute.bind(db);
  const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
    if (sql.includes('SET etag') && !sql.includes('generation = ?,')) throw new Error('crashed');
    return execute(sql, args);
  });
  for (const next of [[2, 1], [3, 2, 1], [4, 3, 2, 1]]) {
    items = next;
    await pass(31 * MINUTE);
  }
  spy.mockRestore();
  await pass(HOUR);
  expect(toOthers().map((x) => x.text.split('\n')[1])).toEqual(['第2号通知', '第3号通知', '第4号通知']);
});

it('同一个网址几条一起看，只读一次', async () => {
  let items = [1];
  site.get = () => xml(...items);
  for (let i = 0; i < 4; i++) await add(feed);
  await pass(HOUR);
  items = [2, 1];
  site.reads = [];
  await pass(31 * MINUTE);
  await pass(5 * MINUTE, MINUTE);
  expect(site.reads).toHaveLength(1);
  expect(toOthers()).toHaveLength(4);
});

it('预览：自带的更新列表直接用，GitHub 换成版本列表，不支持和不许看的当场说', async () => {
  site.get = (url) => (url.endsWith('/feed') ? xml(2, 1) : url.includes('github.com') ? xml('v2') : new Response('<html><head><title>博客</title><link rel="alternate" type="application/rss+xml" href="/feed"></head></html>', { headers: { 'content-type': 'text/html' } }));
  expect(await look('https://blog.test/posts')).toMatchObject({ name: '学校', feed: { count: 2, config: { url: 'https://blog.test/posts', source: 'https://blog.test/feed' } } });
  expect(await look('https://github.com/vercel/next.js/tree/canary')).toMatchObject({ name: 'next.js', feed: { config: { source: 'https://github.com/vercel/next.js/releases.atom' } } });
  now += HOUR;
  vi.setSystemTime(now);
  site.reads = [];
  for (const [url, why] of Object.entries({ 'https://weibo.com/u/1': '微博', 'https://mp.weixin.qq.com/s/x': '微博', 'http://127.0.0.1/': '不能用', 'https://a.test:8080/': '不能用', 'https://u:p@a.test/': '不能用', 'https://bot.test/schedule': '不能用', 'file:///etc/passwd': '不能用' })) expect((await look(url)).error, url).toContain(why);
  expect(site.reads).toEqual([]);
  await platform.savePlatformSettings({ ...platform.DEFAULT_PLATFORM_SETTINGS, noticesBlockedHosts: ['bad.test'] });
  expect((await look('https://www.bad.test/')).error).toContain('管理员');
  // 跳转过去的也要查
  site.get = () => new Response(null, { status: 302, headers: { location: 'http://localhost/admin' } });
  now += HOUR;
  vi.setSystemTime(now);
  expect((await look('https://jump.test/')).error).toContain('不能用');
  expect(site.reads).toEqual(['https://jump.test/']);
  expect((await create(req({ kind: 'feed', botId: 'tg', name: 'x', config: {}, targets: [{ type: 'group', id: '1', name: '' }] }))).status).toBe(400);
});
