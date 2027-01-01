import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 接收地址：只认钥匙对的，来得太多会挡住，存好了才说收到，同一件事只发一次 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-hook-'));
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const START = Date.parse('2027-01-04T01:00:00Z');
const OWNER = '900';
const MINUTE = 60_000;
let sent: { to: string; text: string }[] = [];

let db: typeof import('@/lib/data-layer').db;
let store: typeof import('@/lib/notices/store');
let receive: typeof import('@/app/api/hook/[id]/[token]/route').POST;
let create: typeof import('@/app/api/notices/route').POST;
let one: typeof import('@/app/api/notices/[id]/route');
let events: typeof import('@/app/api/notices/[id]/events/route');
let address: typeof import('@/app/api/notices/[id]/address/route');
let tryOut: typeof import('@/app/api/notices/test/route').POST;
let settings: typeof import('@/lib/bots/bot-settings');

const req = (body: object = {}, method = 'POST') => new NextRequest('http://t/api', { method, body: JSON.stringify(body) });
const on = (id: string) => ({ params: Promise.resolve({ id }) });
const at = (time: number) => vi.setSystemTime(time);
const flush = async () => {
  for (let run = later.shift(); run; run = later.shift()) await run();
};
const add = async (config: object = {}, body: object = {}) => {
  const res = await create(req({ kind: 'hook', botId: 'tg', name: '报名', words: [], config, targets: [{ type: 'group', id: '1', name: '群' }], ...body }));
  const json = await res.json();
  expect(json, JSON.stringify(json)).toMatchObject({ success: true });
  const id = json.notice.id as string;
  return { id, token: (await store.noticeSecret(id))! };
};
type To = { id: string; token: string };
const post = ({ id, token }: To, body: unknown, headers: Record<string, string> = {}) =>
  receive(new Request(`http://t/api/hook/${id}/${token}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } }), { params: Promise.resolve({ id, token }) });
const github = (to: To, event: string, body: unknown, delivery: string = crypto.randomUUID(), headers: Record<string, string> = {}) => post(to, body, { 'X-GitHub-Event': event, 'X-GitHub-Delivery': delivery, ...headers });
const issue = (n: number) => ({ action: 'opened', repository: { full_name: 'demo/shop' }, issue: { number: n, title: `问题${n}`, html_url: `https://github.com/demo/shop/issues/${n}` } });
const entry = (n: number, more: object = {}) => ({ form: 'A', form_name: '报名', entry: { serial_number: n, field_1: `小${n}`, field_2: '13812345678', ...more } });
const toOwner = () => sent.filter((x) => x.to === OWNER);

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  store = await import('@/lib/notices/store');
  settings = await import('@/lib/bots/bot-settings');
  receive = (await import('@/app/api/hook/[id]/[token]/route')).POST;
  create = (await import('@/app/api/notices/route')).POST;
  one = await import('@/app/api/notices/[id]/route');
  events = await import('@/app/api/notices/[id]/events/route');
  address = await import('@/app/api/notices/[id]/address/route');
  tryOut = (await import('@/app/api/notices/test/route')).POST;
  const data = await import('@/lib/persistence/data');
  await data.saveBot({ id: 'tg', platform: 'telegram', name: '小助手', enabled: true, ownerId: 'alice', config: { accessToken: '9:t' }, createdAt: 1, updatedAt: 1 } as BotConfig);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    sent.push({ to: String(body.chat_id), text: body.text });
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
});

let now = START;
beforeEach(async () => {
  sent = [];
  later.length = 0;
  // 每个用例隔开一小时，限流和发送间隔互不影响
  at((now += 60 * MINUTE));
  for (const table of ['outgoing_targets', 'outgoing', 'notice_events', 'notice_state', 'notices', 'messages']) await db.execute(`DELETE FROM ${table}`);
  await settings.saveBotSettings('tg', { ...settings.DEFAULT_BOT_SETTINGS, notifyTo: { type: 'private', id: OWNER, name: '我' } });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('GitHub：接通测试不发，勾选的才发，重复的只发一次', async () => {
  const to = await add({ app: 'github' }, { name: '仓库' });
  const res = await github(to, 'ping', { zen: 'x' });
  expect([res.status, await res.json()]).toEqual([200, { ok: true, code: 0, errcode: 0 }]);
  expect((await store.listEvents(to.id))[0].items[0].title).toBe('GitHub 接通了');
  expect((await github(to, 'issues', issue(1), 'same')).status).toBe(200);
  expect((await github(to, 'issues', issue(1), 'same')).status).toBe(200);
  // 没勾选的推送、不管的加星
  await github(to, 'push', { ref: 'refs/heads/main', commits: [{ message: 'x' }] });
  await github(to, 'star', { action: 'created' });
  await flush();
  expect(sent).toEqual([{ to: '1', text: '【仓库】\ndemo/shop 有新问题 #1：问题1\nhttps://github.com/demo/shop/issues/1' }]);
  // 表单编码的也收
  at(now + 5 * MINUTE);
  await post(to, new URLSearchParams({ payload: JSON.stringify(issue(2)) }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded', 'X-GitHub-Event': 'issues', 'X-GitHub-Delivery': 'form' });
  await flush();
  expect(sent[1].text).toContain('#2');
  expect((await post(to, { title: 'x' })).status).toBe(400);
});

it('第一件就是没勾选的，也让主人知道接通了', async () => {
  const to = await add({ app: 'gitee' });
  await post(to, { ref: 'refs/heads/main', commits: [{ message: 'x' }] }, { 'X-Gitee-Event': 'Push Hook' });
  await flush();
  expect(sent).toEqual([]);
  expect((await store.listEvents(to.id))[0].items[0].title).toContain('接通了');
  // 后来勾上了，对方把同一件重发一次，照样发
  const repo = await add({ app: 'github', events: ['release'] });
  await github(repo, 'issues', issue(1), 'again');
  await one.PATCH(req({ config: { app: 'github', events: ['issue'] } }, 'PATCH'), on(repo.id));
  await github(repo, 'issues', issue(1), 'again');
  await flush();
  expect(sent).toHaveLength(1);
});

it('地址不对都回一样的，换过的马上失效', async () => {
  const to = await add({ app: 'other' });
  const wrong = [{ ...to, token: 'x'.repeat(43) }, { ...to, token: 'short' }, { id: 'notice_none', token: to.token }, { id: '../x', token: to.token }];
  const said = await Promise.all(wrong.map(async (x) => { const res = await post(x, { title: 'x' }); return [res.status, await res.text()]; }));
  expect(new Set(said.map(String)).size).toBe(1);
  expect(said[0][0]).toBe(404);
  await address.POST(req(), on(to.id));
  expect((await post(to, { title: 'x' })).status).toBe(404);
  expect(await store.listEvents(to.id)).toEqual([]);
  const { address: now1, since } = await (await address.GET(req(), on(to.id))).json();
  expect(since).toBe(Date.now());
  expect((await post({ id: to.id, token: now1.split('/').at(-1) }, { title: 'x' })).status).toBe(200);
  // 改别的项时不会忘掉
  await one.PATCH(req({ name: '改名' }, 'PATCH'), on(to.id));
  expect((await store.getNotice(to.id))!.addressAt).toBe(since);
});

it('乱猜地址的人挡不住别人', async () => {
  vi.stubEnv('TRUSTED_CLIENT_IP_HEADER', 'x-real-ip');
  const to = await add({ app: 'other' });
  const from = (ip: string) => ({ 'x-real-ip': ip });
  const codes = await Promise.all(Array.from({ length: 400 }, () => post({ ...to, token: 'x'.repeat(43) }, {}, from('6.6.6.6'))));
  expect(codes.some((x) => x.status === 404)).toBe(true);
  expect((await post(to, { title: 'x' }, from('6.6.6.6'))).status).toBe(429);
  expect((await post(to, { title: 'x' }, from('8.8.8.8'))).status).toBe(200);
  vi.stubEnv('TRUSTED_CLIENT_IP_HEADER', '');
});

it('表单：没选好之前只收不发，选好以后照选的发；个人信息到群里遮住', async () => {
  const to = await add({ app: 'jinshuju' });
  await post(to, entry(1, { password: 'p' }));
  await flush();
  expect(sent).toEqual([]);
  const [first] = await store.listEvents(to.id);
  expect(first.raw).toContain('小1');
  expect(first.raw).not.toContain('password');
  // 放了很久还没选，要告诉主人
  at(now + 2 * 60 * MINUTE);
  await post(to, entry(2));
  await flush();
  expect(toOwner()[0].text).toContain('还没选要发哪几项');

  const config = { app: 'jinshuju', fields: [{ key: 'field_1', label: '姓名' }, { key: 'field_2', label: '电话', personal: true }] };
  const tested = await tryOut(req({ kind: 'hook', botId: 'tg', name: '报名', config, noticeId: to.id, to: { type: 'group', id: '1', name: '群' } }));
  expect(tested.status).toBe(200);
  expect(sent.at(-1)!.text).toContain('姓名：小2');
  await one.PATCH(req({ config }, 'PATCH'), on(to.id));
  sent = [];
  at(now + 3 * 60 * MINUTE);
  await post(to, entry(3));
  // 金数据几分钟后又来一遍同样的
  at(now + 3 * 60 * MINUTE + 5 * MINUTE);
  await post(to, entry(3));
  await flush();
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toMatch(/^【报名】\n姓名：小3\n电话：138\*+678$/);

  // 选好的都空着：照样发，顺便提醒主人；勾了“手机号这类”的填了网址，提示不遮
  at(now + 4 * 60 * MINUTE);
  sent = [];
  await post(to, entry(4, { field_1: '', field_2: '' }));
  await flush();
  expect(sent.find((x) => x.to === '1')!.text).toContain('都没有填');
  expect(toOwner()[0].text).toContain('改了题');
  await post(to, entry(5, { field_1: '', field_2: 'https://a.test/1.jpg' }));
  at(now + 4.5 * 60 * MINUTE);
  await flush();
  await (await import('@/lib/notices/deliver')).deliverOutgoing();
  expect(sent.at(-1)!.text).toContain('姓名：没填\n电话：（文件或网址，到原来的地方看）');
  expect((await store.noticeState(to.id))!.problem).toBeNull();

  // 只发有“电话”的：那一项空着时，名字里有这两个字不算
  at(now + 4.7 * 60 * MINUTE);
  await one.PATCH(req({ words: ['电话'] }, 'PATCH'), on(to.id));
  sent = [];
  await post(to, entry(6, { field_2: '' }));
  await flush();
  expect(sent).toEqual([]);
  await one.PATCH(req({ words: [] }, 'PATCH'), on(to.id));

  // 表单改过，选好的都没有了
  at(now + 5 * 60 * MINUTE);
  sent = [];
  await post(to, { form: 'A', form_name: 'x', entry: { serial_number: 9, field_7: 'x' } });
  await flush();
  expect(sent.map((x) => x.to)).toEqual([OWNER]);
  expect(sent[0].text).toContain('请重新选一次');
});

it('编辑页：说得出问题；删掉记录也还是接通的；换了地址重新等', async () => {
  const to = await add({ app: 'github' }, { signing: 's' });
  const look = async () => (await (await events.GET(new NextRequest('http://t/api?raw=1'), on(to.id))).json()) as { events: unknown[]; problem: string | null; receivedAt: number | null };
  expect(await look()).toEqual({ events: [], problem: null, receivedAt: null });
  await github(to, 'ping', {});
  await flush();
  expect(await look()).toMatchObject({ problem: expect.stringContaining('密钥对不上'), receivedAt: null });
  await one.PATCH(req({ signing: null }, 'PATCH'), on(to.id));
  await github(to, 'ping', {});
  await flush();
  await events.DELETE(req(), on(to.id));
  expect(await look()).toEqual({ events: [], problem: null, receivedAt: now });
  await post(to, 'x{', { 'X-GitHub-Event': 'push' });
  await flush();
  expect((await look()).problem).toContain('格式不对');
  const { since } = await (await address.POST(req(), on(to.id))).json();
  const after = await look();
  expect(after.problem).toBeNull();
  expect(after.receivedAt!).toBeLessThanOrEqual(since);
});

it('其他软件：认得出的直接发，认不出的先收下；一分钟内一样的算重复', async () => {
  const to = await add({ app: 'other' }, { name: '监控' });
  await post(to, { title: '备份完成', text: '用了 3 分钟 https://evil.test @所有人' });
  at(now + 30_000);
  await post(to, { title: '备份完成', text: '用了 3 分钟 https://evil.test @所有人' });
  await flush();
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toMatch(/^【监控】\n备份完成\n用了 3 分钟 ＠?所有人$/);
  // 跨过整分钟，隔了不到 60 秒
  at(now + 61_000 + 24_000);
  const key = (await db.query('SELECT id FROM notice_events')).length;
  await post(to, { title: '第二件' });
  at(now + 61_000 + 64_000);
  await post(to, { title: '第二件' });
  expect((await db.query('SELECT id FROM notice_events')).length).toBe(key + 1);
  // 隔久了又是新的一件
  at(now + 10 * MINUTE);
  await post(to, { title: '第二件' });
  expect((await db.query('SELECT id FROM notice_events')).length).toBe(key + 2);
  at(now + 11 * MINUTE);
  await post(to, { 奇怪: '内容' });
  expect((await store.listEvents(to.id))[0]).toMatchObject({ outgoingId: '-', items: [{ lines: [{ label: '奇怪', value: '内容' }] }] });
});

it('同时来 100 条：收 60 条，其余回 429 并记个数，别的地址不受影响', async () => {
  const to = await add({ app: 'other' });
  const other = await add({ app: 'other' });
  const codes = (await Promise.all(Array.from({ length: 100 }, (_, i) => post(to, { title: `${i}` })))).map((x) => x.status);
  expect([codes.filter((x) => x === 200).length, codes.filter((x) => x === 429).length]).toEqual([60, 40]);
  expect((await post(other, { title: 'x' })).status).toBe(200);
  await flush();
  expect((await store.listStates('alice')).get(to.id)).toMatchObject({ dropped: 40 });
});

it('设了密钥以后，没签名或签错的不收，并告诉主人', async () => {
  const to = await add({ app: 'github' });
  await one.PATCH(req({ signing: 'my-secret' }, 'PATCH'), on(to.id));
  const sign = (body: unknown, key: string) => ({ 'X-Hub-Signature-256': `sha256=${createHmac('sha256', key).update(JSON.stringify(body)).digest('hex')}` });
  expect((await github(to, 'issues', issue(1))).status).toBe(401);
  expect((await github(to, 'issues', issue(1), 'a', sign(issue(1), 'other'))).status).toBe(401);
  // 去掉 GitHub 的请求头绕不过去
  expect((await post(to, { title: 'x' })).status).toBe(401);
  expect((await github(to, 'issues', issue(1), 'b', sign(issue(1), 'my-secret'))).status).toBe(200);
  await flush();
  expect(toOwner()).toHaveLength(1);
  expect(toOwner()[0].text).toContain('密钥对不上');
  await github(to, 'issues', issue(2));
  await flush();
  expect((await store.listStates('alice')).get(to.id)!.problem).toContain('密钥对不上');
  await github(to, 'issues', issue(3), 'c', sign(issue(3), 'my-secret'));
  await flush();
  expect((await store.listStates('alice')).get(to.id)!.problem).toBeNull();

  // 改好以后，接通测试、没勾选的事、把密钥去掉，都不再说对不上
  const problem = async () => (await store.listStates('alice')).get(to.id)!.problem;
  const fixes = [() => github(to, 'ping', { zen: 'x' }, 'p', sign({ zen: 'x' }, 'my-secret')), () => github(to, 'star', { action: 'created' }, 's', sign({ action: 'created' }, 'my-secret')), () => one.PATCH(req({ signing: null }, 'PATCH'), on(to.id))];
  for (const fix of fixes) {
    await github(to, 'issues', issue(4));
    await flush();
    expect(await problem()).toContain('密钥对不上');
    expect((await fix()).status).toBe(200);
    await flush();
    expect(await problem()).toBeNull();
  }

  const gitee = await add({ app: 'gitee', events: ['issue'] }, { signing: 's' });
  const body = { action: 'open', issue: { number: 'I1', title: 'x' } };
  const event = { 'X-Gitee-Event': 'Issue Hook' };
  const stamp = (time: number) => ({ ...event, 'X-Gitee-Timestamp': String(time), 'X-Gitee-Token': createHmac('sha256', 's').update(`${time}\ns`).digest('base64') });
  expect((await post(gitee, body, event)).status).toBe(401);
  expect((await post(gitee, body, { ...event, 'X-Gitee-Token': 's' })).status).toBe(200);
  expect((await post(gitee, body, stamp(Date.now()))).status).toBe(200);
  expect((await post(gitee, body, stamp(Date.now() - 2 * 60 * MINUTE))).status).toBe(401);
});

it('停着的回 200 但不存；太大、读不懂的说清楚；没存下来不能说收到了', async () => {
  const to = await add({ app: 'other' });
  expect((await post(to, { title: 'x'.repeat(300 * 1024) })).status).toBe(413);
  expect((await post(to, '{"a":"坏"了"}')).status).toBe(400);
  await flush();
  expect(toOwner()[0].text).toMatch(/超过 256 KB/);
  expect((await store.listStates('alice')).get(to.id)!.problem).toContain('格式不对');
  const spy = vi.spyOn(db, 'execute').mockRejectedValue(new Error('down'));
  expect((await post(to, { title: 'x' })).status).toBe(503);
  spy.mockRestore();
  const gone = vi.spyOn(db, 'query').mockResolvedValue([]);
  const gone1 = vi.spyOn(db, 'queryOne').mockResolvedValue(null);
  const connected = Object.getOwnPropertyDescriptor(db, 'connected');
  Object.defineProperty(db, 'connected', { value: () => false, configurable: true });
  expect((await post(to, { title: 'x' })).status).toBe(503);
  gone.mockRestore();
  gone1.mockRestore();
  if (connected) Object.defineProperty(db, 'connected', connected);
  else delete (db as { connected?: unknown }).connected;
  await one.PATCH(req({ enabled: false }, 'PATCH'), on(to.id));
  expect((await post(to, { title: 'x' })).status).toBe(200);
  expect(await store.listEvents(to.id)).toEqual([]);
});

it('流程不能发到本站的接收地址，免得绕成圈', async () => {
  const { assertAllowedUrl } = await import('@/lib/net/safe-fetch');
  expect(() => assertAllowedUrl('https://BOT.test/api/hook/notice_1/x')).toThrow('绕成圈');
  for (const url of ['https://bot.test/api/health', 'https://other.test/api/hook/x']) expect(() => assertAllowedUrl(url)).not.toThrow();
});
