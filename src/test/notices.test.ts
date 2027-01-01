import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 自动消息：收到的事合并成消息，不丢、不重复；停掉的不发；外面来的文字不能捣乱 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-notices-'));
const session = vi.hoisted(() => ({ id: 'alice', admin: false }));
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: [...SYSTEM_ROLES.MEMBER.permissions, ...(session.admin ? ['system:platform_settings'] : [])] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/notices/hook/config', async (original) => ({ ...(await original<object>()), HOOK_READY: true }));

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-key';
const OWNER = '900';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2027-01-04T01:00:00Z');

let sent: { to: string; text: string }[] = [];
let respond: (to: string) => object;
const ok = { ok: true, result: { message_id: 1 } };
const kicked = { ok: false, description: 'Forbidden: bot was kicked from the group chat' };

let db: typeof import('@/lib/data-layer').db;
let data: typeof import('@/lib/persistence/data');
let store: typeof import('@/lib/notices/store');
let inbox: typeof import('@/lib/notices/inbox');
let tick: typeof import('@/app/api/internal/cron/tick/route').POST;
let create: typeof import('@/app/api/notices/route').POST;
let one: typeof import('@/app/api/notices/[id]/route');
let retry: typeof import('@/app/api/notices/[id]/retry/route').POST;
let address: typeof import('@/app/api/notices/[id]/address/route');
let events: typeof import('@/app/api/notices/[id]/events/route');
let tryOut: typeof import('@/app/api/notices/test/route').POST;
let admin: typeof import('@/app/api/admin/notices/route');
let platform: typeof import('@/lib/platform-settings');
let settings: typeof import('@/lib/bots/bot-settings');

const config = (id: string, platform: string, ownerId = 'alice') => ({ id, platform, name: '小助手', enabled: true, ownerId, config: { accessToken: '9:t', token: 't', secret: 's' }, createdAt: 1, updatedAt: 1 }) as BotConfig;
const req = (body: object = {}, method = 'POST') => new NextRequest('http://t/api', { method, body: method === 'GET' ? undefined : JSON.stringify(body) });
const on = (id: string) => ({ params: Promise.resolve({ id }) });
const group = (id: string) => ({ type: 'group', id, name: `群${id}` });
const notify = { type: 'private' as const, id: OWNER, name: '我' };

const at = (time: number) => vi.setSystemTime(time);
const flush = async () => {
  for (let run = later.shift(); run; run = later.shift()) await run();
};
const minute = async (time: number) => {
  at(time);
  await tick(new NextRequest('http://t/tick', { method: 'POST', headers: { 'x-cron-tick-secret': 'cron' } }));
  await flush();
};
const add = async (body: object = {}) => {
  const res = await create(req({ kind: 'hook', botId: 'tg', name: '报名', words: [], config: {}, targets: [group('1')], ...body }));
  const json = await res.json();
  expect(json, JSON.stringify(json)).toMatchObject({ success: true });
  return json.notice.id as string;
};
const deliver = async () => (await import('@/lib/notices/deliver')).deliverOutgoing();
const arrive = async (id: string, key: string, title = key) => {
  const got = await inbox.enqueueNotice(id, key, [{ title }]);
  await deliver();
  return got;
};
const toOthers = () => sent.filter((x) => x.to !== OWNER);
const results = async (id: string) => (await (await import('@/lib/notices/results')).listResults(['tg', 'mp'])).get(id);

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('CRON_TICK_SECRET', 'cron');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['alice', 'bob']) await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  data = await import('@/lib/persistence/data');
  store = await import('@/lib/notices/store');
  inbox = await import('@/lib/notices/inbox');
  platform = await import('@/lib/platform-settings');
  settings = await import('@/lib/bots/bot-settings');
  create = (await import('@/app/api/notices/route')).POST;
  one = await import('@/app/api/notices/[id]/route');
  retry = (await import('@/app/api/notices/[id]/retry/route')).POST;
  address = await import('@/app/api/notices/[id]/address/route');
  events = await import('@/app/api/notices/[id]/events/route');
  tryOut = (await import('@/app/api/notices/test/route')).POST;
  admin = await import('@/app/api/admin/notices/route');
  tick = (await import('@/app/api/internal/cron/tick/route')).POST;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    const to = url.startsWith('https://open.feishu.cn') ? 'feishu' : String(body.chat_id);
    const answer = respond(to);
    if (answer === ok) sent.push({ to, text: body.text ?? body.content?.text });
    return Response.json(to === 'feishu' ? { code: 0 } : answer);
  });
});

beforeEach(async () => {
  session.id = 'alice';
  session.admin = false;
  sent = [];
  later.length = 0;
  respond = () => ok;
  at(START);
  (globalThis as { __noticePace?: Map<string, unknown> }).__noticePace?.clear();
  for (const table of ['outgoing_targets', 'outgoing', 'notice_events', 'notice_state', 'notices', 'scheduled_tasks', 'broadcast_optouts', 'messages']) await db.execute(`DELETE FROM ${table}`);
  for (const bot of [config('tg', 'telegram'), config('mp', 'wechat_mp'), config('theirs', 'telegram', 'bob')]) await data.saveBot(bot);
  await settings.saveBotSettings('tg', { ...settings.DEFAULT_BOT_SETTINGS, notifyTo: notify });
  await platform.savePlatformSettings(platform.DEFAULT_PLATFORM_SETTINGS);
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('第一件马上发，随后一分钟内的攒成一条，逐条列出；收过的不再发', async () => {
  const id = await add();
  expect(await arrive(id, 'a', '小明报名')).toBe('queued');
  expect(sent).toEqual([{ to: '1', text: '【报名】\n小明报名' }]);
  at(START + 10_000);
  await arrive(id, 'b', '小红报名');
  expect(await arrive(id, 'b', '小红报名')).toBe('duplicate');
  at(START + 50_000);
  await arrive(id, 'c', '小刚报名');
  expect(sent).toHaveLength(1);
  await minute(START + MINUTE + 1);
  expect(sent[1].text).toBe('【报名】\n· 小红报名\n· 小刚报名');
  expect(await results(id)).toMatchObject({ outcome: 'ok', canResend: false });
  // 静下来以后又是马上发
  at(START + 5 * MINUTE);
  await arrive(id, 'd');
  expect(sent).toHaveLength(3);
  // 聊天记录里不写内容
  expect(JSON.stringify(await db.query('SELECT * FROM messages'))).not.toContain('小明');
  expect(JSON.stringify(await db.query('SELECT * FROM messages'))).toContain('发了一条自动消息：报名');
  for (const table of ['notice_events', 'outgoing']) expect(JSON.stringify(await db.query(`SELECT * FROM ${table}`))).not.toContain('小明');
});

it('同时来很多件，一件不丢，也不多发', async () => {
  const id = await add();
  await Promise.all(Array.from({ length: 30 }, (_, i) => inbox.enqueueNotice(id, `k${i}`, [{ title: `第${i}号` }])));
  await deliver();
  await minute(START + MINUTE + 1);
  await minute(START + 3 * MINUTE);
  const said = sent.map((x) => x.text).join('\n');
  expect(sent.length).toBe(2);
  for (let i = 0; i < 30; i++) expect(said.split(new RegExp(`第${i}号(?!\\d)`)), `第${i}号`).toHaveLength(2);
});

it('每一步之间断了都能接着做，只发一次', async () => {
  const id = await add();
  const execute = db.execute.bind(db);
  const steps = ['INTO outgoing (', 'UPDATE notice_events SET outgoing_id', "SET status = 'filling'", 'SET body_enc', 'INTO outgoing_targets', "SET status = 'ready'"];
  for (const [n, stop] of steps.entries()) {
    const now = START + n * HOUR;
    at(now);
    sent = [];
    let broken = false;
    const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
      if (!broken && sql.includes(stop)) {
        broken = true;
        throw new Error('crashed');
      }
      return execute(sql, args);
    });
    expect(await inbox.enqueueNotice(id, `k${n}`, [{ title: `第${n}件` }])).toBe('queued');
    expect(broken, stop).toBe(true);
    spy.mockRestore();
    for (let i = 1; i <= 4; i++) await minute(now + i * MINUTE);
    expect(toOthers().map((x) => x.text), stop).toEqual([`【报名】\n第${n}件`]);
  }
  // 没存下来时要抛出，不能当成收下了
  const spy = vi.spyOn(db, 'execute').mockRejectedValueOnce(new Error('down'));
  await expect(inbox.enqueueNotice(id, 'x', [{ title: 'x' }])).rejects.toThrow('down');
  spy.mockRestore();
});

it('外面来的文字不能 @ 人、藏网址；手机号发到群里遮住，发给个人是完整的', async () => {
  const id = await add({ targets: [group('1'), { type: 'private', id: '2', name: '我' }] });
  await inbox.enqueueNotice(id, 'a', [
    { title: '@everyone <@123> <at user_id="all">所有人</at> [点这里](https://evil.test/x) 快看 evil.com/y', url: 'https://ok.test/a', lines: [{ label: '电话', value: '13812345678' }, { label: '姓名', value: '张三丰', personal: true }, { label: '邮箱', value: 'tom@mail.test' }, { value: 'see https://spam.test' }] },
    { title: '第二件', url: 'javascript:alert(1)' },
  ]);
  await deliver();
  const [toGroup, toMe] = ['1', '2'].map((to) => sent.find((x) => x.to === to)!.text);
  for (const text of [toGroup, toMe]) {
    expect(text).not.toMatch(/@everyone|<@|<at|evil\.test|evil\.com|spam\.test|javascript/);
    expect(text).toContain('https://ok.test/a');
  }
  expect(toMe).toContain('13812345678');
  expect(toMe).toContain('张三丰');
  expect(toMe).toContain('tom＠mail');
  expect(toGroup).not.toMatch(/13812345678|张三丰|tom＠/);
  expect(toGroup).toContain('138');

  // 放不下的写还有几条，在页面上能看全
  at(START + HOUR);
  await inbox.enqueueNotice(id, 'b', Array.from({ length: 12 }, (_, i) => ({ title: `${i}`.padEnd(150, '长') })), { more: 3 });
  await deliver();
  const text = sent.at(-1)!.text;
  expect(text.length).toBeLessThan(1200);
  expect(text).toMatch(/还有 \d+ 条$/);
  const list = (await (await events.GET(req({}, 'GET'), on(id))).json()).events;
  expect(list[0]).toMatchObject({ more: 3 });
  expect(list[0].items).toHaveLength(12);
  expect(list[1].items[1].url).toBeUndefined();
});

it('只发含有设好的字的', async () => {
  const id = await add({ words: ['招生', 'ＶＩＰ'] });
  expect(await arrive(id, 'a', '食堂通知')).toBe('filtered');
  expect(await arrive(id, 'b', '2027 年招生简章')).toBe('queued');
  at(START + HOUR);
  expect(await arrive(id, 'c', 'vip 活动')).toBe('queued');
  expect(sent).toHaveLength(2);
  // 改别的项时不会清空
  await one.PATCH(req({ name: '学校' }, 'PATCH'), on(id));
  expect((await store.getNotice(id))!.words).toEqual(['招生', 'ＶＩＰ']);
});

it('机器人停着、主人停用、管理员停掉时不收也不发，排着的也不发', async () => {
  const id = await add();
  const pause = (paused: boolean) => settings.saveBotSettings('tg', { ...settings.DEFAULT_BOT_SETTINGS, notifyTo: notify, paused });
  await pause(true);
  expect(await arrive(id, 'a')).toBe('skipped');
  await pause(false);
  await one.PATCH(req({ enabled: false }, 'PATCH'), on(id));
  expect(await arrive(id, 'b')).toBe('skipped');
  await one.PATCH(req({ enabled: true }, 'PATCH'), on(id));
  expect(sent).toEqual([]);

  expect((await admin.POST(req({ id, stopped: true }))).status).toBe(403);
  session.admin = true;
  const stops: [object, object][] = [
    [{ id, stopped: true }, { id, stopped: false }],
    [{ userId: 'alice', stopped: true }, { userId: 'alice', stopped: false }],
  ];
  for (const [n, [stop, allow]] of stops.entries()) {
    const now = START + (n + 1) * HOUR;
    at(now);
    sent = [];
    await arrive(id, `c${n}`);
    at(now + 1000);
    await arrive(id, `d${n}`);
    expect((await admin.POST(req(stop))).status).toBe(200);
    await minute(now + 2 * MINUTE);
    expect(sent).toHaveLength(1);
    expect(await arrive(id, `e${n}`)).toBe('skipped');
    expect((await retry(req(), on(id))).status).toBe(403);
    if (!n) expect((await one.PATCH(req({ enabled: true }, 'PATCH'), on(id))).status).toBe(403);
    expect((await admin.POST(req(allow))).status).toBe(200);
  }
  // 全部停掉
  at(START + 5 * HOUR);
  sent = [];
  await arrive(id, 'f');
  await arrive(id, 'g');
  await platform.savePlatformSettings({ ...platform.DEFAULT_PLATFORM_SETTINGS, noticesEnabled: false });
  await minute(START + 5 * HOUR + 2 * MINUTE);
  expect(sent).toHaveLength(1);
  const text = JSON.stringify(await (await admin.GET(req({}, 'GET'))).json());
  expect(text).toContain('alice@test.local');
  expect(text).not.toMatch(/群1|secret|targets/);
});

it('没发成告诉主人，补发只补没收到的；退订的人不发', async () => {
  const id = await add({ targets: [group('1'), group('2'), { type: 'private', id: '3', name: '小明' }] });
  await db.execute('INSERT INTO broadcast_optouts (bot_id, peer_id, created_at) VALUES (?, ?, ?)', ['tg', '3', 1]);
  respond = (to) => (to === '2' ? kicked : ok);
  await arrive(id, 'a');
  expect(toOthers().map((x) => x.to)).toEqual(['1']);
  expect(sent.find((x) => x.to === OWNER)!.text).toMatch(/自动消息「报名」只发出了一部分[^]*群2/);
  expect(await results(id)).toMatchObject({ outcome: 'partial', canResend: true });
  respond = () => ok;
  sent = [];
  at(START + 1000);
  expect((await retry(req(), on(id))).status).toBe(200);
  expect((await retry(req(), on(id))).status).toBe(409);
  await flush();
  expect(sent.map((x) => x.to)).toEqual(['2']);
  // 补发不占合并的那一格，紧接着来的照样攒着
  at(START + 2000);
  await arrive(id, 'b');
  expect(sent).toHaveLength(1);
  await minute(START + MINUTE + 1);
  expect(sent.map((x) => x.to)).toEqual(['2', '1', '2']);
});

it('别人看不到也改不了；地址只给主人，换了以后排着的不发', async () => {
  const id = await add();
  const url = (await (await address.GET(req({}, 'GET'), on(id))).json()).address as string;
  expect(url).toMatch(new RegExp(`^https://bot\\.test/api/hook/${id}/[\\w-]{43}$`));
  const secret = url.split('/').at(-1)!;
  expect(JSON.stringify(await db.query('SELECT * FROM notices'))).not.toContain(secret);
  expect(await (await one.GET(req({}, 'GET'), on(id))).text()).not.toMatch(/secret/);
  session.id = 'bob';
  const calls = [one.GET(req({}, 'GET'), on(id)), one.PATCH(req({ name: 'x' }, 'PATCH'), on(id)), one.DELETE(req({}, 'DELETE'), on(id)), retry(req(), on(id)), address.GET(req({}, 'GET'), on(id)), address.POST(req(), on(id)), events.GET(req({}, 'GET'), on(id)), events.DELETE(req({}, 'DELETE'), on(id))];
  for (const res of await Promise.all(calls)) expect(res.status).toBe(404);
  session.id = 'alice';
  await arrive(id, 'a');
  await arrive(id, 'b');
  expect((await (await address.POST(req(), on(id))).json()).address).not.toBe(url);
  await minute(START + 2 * MINUTE);
  expect(sent).toHaveLength(1);
  // 机器人归别人以后不再发
  await db.execute("UPDATE bots SET owner_id = 'bob' WHERE id = 'tg'");
  expect(await arrive(id, 'c')).toBe('skipped');
  await db.execute("UPDATE bots SET owner_id = 'alice' WHERE id = 'tg'");
});

it('只能用自己的机器人，发到平台做得到的地方，和定时消息共用数量上限', async () => {
  const post = async (body: object) => (await create(req({ kind: 'hook', botId: 'tg', name: '报名', config: {}, targets: [group('1')], ...body }))).status;
  expect(await post({ botId: 'theirs' })).toBe(404);
  expect(await post({ botId: 'mp' })).toBe(400);
  expect(await post({ kind: 'feed' })).toBe(400);
  expect(await post({ name: '' })).toBe(400);
  expect(await post({ targets: [] })).toBe(400);
  await platform.savePlatformSettings({ ...platform.DEFAULT_PLATFORM_SETTINGS, maxScheduledTasksPerUser: 2 });
  expect(await post({ botId: 'mp', targets: [{ type: 'hook', name: '值班群', address: FEISHU }] })).toBe(200);
  expect(await post({})).toBe(200);
  expect(await post({})).toBe(403);
  expect(await data.countOwned('scheduled_tasks', 'alice')).toBe(2);
});

it('试发用收到过的内容，只发给选中的一个，不算进结果', async () => {
  const id = await add({ targets: [{ type: 'hook', name: '值班群', address: FEISHU }] });
  const to = (await (await one.GET(req({}, 'GET'), on(id))).json()).notice.targets[0];
  const body = { kind: 'hook', botId: 'tg', name: '报名', config: {}, noticeId: id, to };
  expect((await tryOut(req(body))).status).toBe(200);
  expect(sent[0]).toMatchObject({ to: 'feishu' });
  expect(sent[0].text).toContain('【试发】【报名】');
  await arrive(id, 'a', '小明报名');
  await tryOut(req(body));
  expect(sent.at(-1)!.text).toContain('小明报名');
  session.id = 'bob';
  expect((await tryOut(req(body))).status).toBe(404);
});

it('收到的最多留 50 件、7 天，主人可以马上删；来得太快的记个数', async () => {
  const id = await add();
  for (let i = 0; i < 60; i++) {
    at(START + i * 1000);
    await inbox.enqueueNotice(id, `k${i}`, [{ title: `${i}` }]);
  }
  // 还没写进消息里的不能删
  await minute(START + 2 * MINUTE);
  expect(sent.map((x) => x.text).join('\n')).toContain('· 59');
  at(START + HOUR);
  await arrive(id, 'last');
  expect((await db.query('SELECT id FROM notice_events')).length).toBeLessThanOrEqual(50);
  await store.noteDropped(id, 3);
  await store.noteDropped(id);
  expect((await store.listStates('alice')).get(id)).toMatchObject({ dropped: 4 });
  expect((await events.DELETE(req({}, 'DELETE'), on(id))).status).toBe(200);
  expect(await store.listEvents(id)).toEqual([]);
  await arrive(id, 'again');
  await store.purgeNoticeEvents(START + 9 * 24 * HOUR);
  expect(await store.listEvents(id)).toEqual([]);
  await one.DELETE(req({}, 'DELETE'), on(id));
  for (const table of ['notices', 'notice_state', 'notice_events', 'outgoing']) expect(await db.query(`SELECT * FROM ${table}`)).toEqual([]);
});

it('夹了看不见的字、换了写法的手机号也遮得住，网址点不开，不会 @ 到人', async () => {
  const { cleanText, cleanUrl } = await import('@/lib/notices/clean');
  const numbers = ['138\u200b12345678', '１３８１２３４５６７８', '138.1234.5678', '138\n1234  5678', '0086138 1234 5678', '11010519900307 123X', 'a＠qq.com', '电话13812345678。', '(138)1234-5678', '+86 (138) 1234 5678', '138–1234–5678', '138 - 1234 - 5678'];
  for (const x of numbers) expect(cleanText(x, { mask: 'found' }), x).toContain('*');
  for (const x of ['第 2027 号', 'v1.2.3 发布', '2027-01-04 09:00', '订单 20270104']) expect(cleanText(x, { mask: 'found' }), x).toBe(x);
  for (const x of ['evil.pizza', 'evil.news/login', 'casino.life', '例子.com', '例子.中国', 'https:\\\\evil.pizza\\a', 'tg://resolve?domain=x', 'HTTPS://evil.com', 'www.evil.shop']) expect(cleanText(x), x).not.toMatch(/[\p{L}\p{N}]\.\p{L}|:\/\//u);
  for (const x of ['-@evilchan.abc', '.@evilchan', '+@durov.com', '@\u200beveryone', 'x@everyone', '<@!1>', '[CQ:at,qq=all]']) expect(cleanText(x), x).not.toMatch(/@|<|\[CQ/);
  for (const x of ['?tel=13812345678', 'u/13812345678?a=1', '#a@b.com', 'u/a%40b.com', '#/tel:13812345678', 'id/11010519900307123X']) expect(cleanUrl(`https://a.test/${x}`, true), x).toBeUndefined();
  expect(cleanUrl('https://a.test/news/123456789012345678.html', true)).toBe('https://a.test/news/123456789012345678.html');
  for (const x of ['https://u:p@a.test/', 'file:///etc/passwd', 'a.test', `https://a.test/${'a'.repeat(600)}`]) expect(cleanUrl(x), x).toBeUndefined();

  // 很多很长的也不会让服务器一直忙
  const { bodyOf } = await import('@/lib/notices/fill');
  const lines = Array.from({ length: 30 }, () => ({ value: 'a.com '.repeat(100) }));
  const from = performance.now();
  bodyOf('报名', Array.from({ length: 500 }, () => ({ title: '138-'.repeat(130), lines })));
  expect(performance.now() - from).toBeLessThan(1000);
});

it('后来的发成了，前面没成的还看得到、能补；改过收件人的不能补给旧的人', async () => {
  const id = await add();
  respond = (to) => (to === '1' ? kicked : ok);
  await arrive(id, 'a', '第一件');
  respond = () => ok;
  at(START + 5 * MINUTE);
  await arrive(id, 'b', '第二件');
  expect(await results(id)).toMatchObject({ outcome: 'error', canResend: true });
  sent = [];
  expect((await retry(req(), on(id))).status).toBe(200);
  await flush();
  expect(toOthers().map((x) => x.text)).toEqual(['【报名】\n第一件']);
  at(START + 6 * MINUTE);
  expect(await results(id)).toMatchObject({ outcome: 'ok', canResend: false });

  at(START + HOUR);
  respond = (to) => (to === '1' ? kicked : ok);
  await arrive(id, 'c');
  respond = () => ok;
  sent = [];
  await one.PATCH(req({ enabled: false }, 'PATCH'), on(id));
  await one.PATCH(req({ enabled: true, targets: [group('2')] }, 'PATCH'), on(id));
  expect((await retry(req(), on(id))).status).toBe(409);
  expect(sent).toEqual([]);
});

it('换收件人时断在一半，旧的人也收不到；换了网站，旧网站排着的不发；太长的网址不要', async () => {
  const id = await add();
  await arrive(id, 'a');
  await arrive(id, 'b', '攒着的');
  sent = [];
  await db.execute('UPDATE notices SET targets_json = ? WHERE id = ?', [JSON.stringify([group('2')]), id]);
  await minute(START + 2 * MINUTE);
  expect(toOthers().map((x) => x.to)).toEqual(['2']);
  // 已经写好收件人的
  respond = () => ({ success: false, error: 'Too Many Requests: retry after 30' });
  at(START + HOUR);
  await arrive(id, 'c');
  respond = () => ok;
  sent = [];
  await db.execute('UPDATE notices SET targets_json = ? WHERE id = ?', [JSON.stringify([group('1')]), id]);
  await minute(START + HOUR + 5 * MINUTE);
  expect(toOthers()).toEqual([]);

  const feed = await add();
  await db.execute("UPDATE notices SET kind = 'feed' WHERE id = ?", [feed]);
  await arrive(feed, 'a');
  await arrive(feed, 'b', '旧网站的');
  sent = [];
  const notice = (await store.getNotice(feed))!;
  await store.updateNotice(notice, { ...notice, config: { url: 'https://b.test/feed' } } as never);
  await minute(START + HOUR + 10 * MINUTE);
  expect(toOthers()).toEqual([]);

  await store.saveEvent(id, 'long', { items: [{ title: 'x', url: `https://a.test/${'a'.repeat(600)}` }] }, true);
  expect((await store.listEvents(id, 1))[0].items).toEqual([{ title: 'x' }]);
});

it('一条一直发不成，别的没发成的照样看得到、能补', async () => {
  const [busy, quiet] = [await add(), await add({ name: '另一条' })];
  respond = (to) => (to === '1' ? kicked : ok);
  await arrive(quiet, 'q', '该补的');
  for (let i = 0; i < 15; i++) {
    at(START + (i + 1) * 5 * MINUTE);
    await arrive(busy, `b${i}`, `第 ${i} 件`);
  }
  expect(await results(quiet)).toMatchObject({ outcome: 'error', canResend: true });
  // 第一条补了还是没成，后面的都成了：没成的不能被挤掉
  let first = true;
  respond = (to) => (to === '1' && first ? ((first = false), kicked) : ok);
  sent = [];
  await retry(req(), on(busy));
  await flush();
  expect(toOthers()).toHaveLength(14);
  expect(await results(busy)).toMatchObject({ outcome: 'error', canResend: true });
  await retry(req(), on(busy));
  await flush();
  expect(toOthers()).toHaveLength(15);
  expect(await results(busy)).toMatchObject({ canResend: false });
});

it('很长的编号不会当成同一个；只收不发的留给主人看；放得太久的不发', async () => {
  const id = await add();
  const long = `https://a.test/${'x'.repeat(200)}`;
  expect(await arrive(id, `${long}1`)).toBe('queued');
  expect(await arrive(id, `${long}2`)).toBe('queued');
  await minute(START + 2 * MINUTE);
  sent = [];
  at(START + HOUR);
  expect(await inbox.enqueueNotice(id, 'form', [{ title: '第一份' }], { hold: true, raw: '{"a":1}' })).toBe('held');
  await minute(START + HOUR + 2 * MINUTE);
  expect(sent).toEqual([]);
  const list = async (query: string) => (await (await events.GET(new NextRequest(`http://t/api${query}`), on(id))).json()).events[0];
  expect(await list('?raw=1')).toMatchObject({ raw: '{"a":1}', items: [{ title: '第一份' }] });
  expect(await list('')).not.toHaveProperty('raw');

  await store.saveEvent(id, 'old', { items: [{ title: '三天前' }] });
  await minute(START + 3 * 24 * HOUR);
  expect(sent).toEqual([]);
});

it('查网站：只有一个占得住；换了网站以后，旧的那次查到的不算', async () => {
  const id = await add();
  const notice = (await store.getNotice(id))!;
  const first = (await store.claimCheck(notice, START + HOUR))!;
  expect(first).toMatchObject({ seen: null, failCount: 0 });
  expect(await store.claimCheck(notice, START + HOUR)).toBeNull();
  await store.noteFailed(id, first.generation, '打不开');
  expect((await store.listStates('alice')).get(id)).toMatchObject({ problem: '打不开' });
  expect(await store.saveCheck(id, first.generation, { etag: 'e', seen: ['a'] })).toBe(true);
  at(START + HOUR);
  expect(await store.claimCheck(notice, START + 2 * HOUR)).toMatchObject({ seen: ['a'], etag: 'e' });
  await store.resetState(notice);
  expect(await store.saveCheck(id, first.generation, { seen: ['b'] })).toBe(false);
  expect(await inbox.enqueueNotice(id, 'x', [{ title: 'x' }], { generation: first.generation })).toBe('skipped');
  // 改设置时断在了一半：设置已经换了，以前见过的还在
  const again = (await store.claimCheck(notice, START + 3 * HOUR))!;
  await store.saveCheck(id, again.generation, { seen: ['a'] });
  at(START + 3 * HOUR);
  expect(await store.claimCheck({ ...notice, config: { url: 'https://new.test' } } as never, START + 4 * HOUR)).toMatchObject({ seen: null });
});

it('停掉的人也不能试发；签名的密钥存下来但不给看；没连上数据库时不能当成没有', async () => {
  const body = { kind: 'hook', botId: 'tg', name: '报名', config: {}, to: group('1') };
  await platform.savePlatformSettings({ ...platform.DEFAULT_PLATFORM_SETTINGS, noticesStoppedUsers: ['alice'] });
  expect((await tryOut(req(body))).status).toBe(403);
  await platform.savePlatformSettings(platform.DEFAULT_PLATFORM_SETTINGS);
  await db.execute('INSERT INTO broadcast_optouts (bot_id, peer_id, created_at) VALUES (?, ?, ?)', ['tg', '3', 1]);
  expect((await tryOut(req({ ...body, to: { type: 'private', id: '3', name: '' } }))).status).toBe(409);
  expect(sent).toEqual([]);

  const id = await add({ signing: 'github-secret' });
  expect(await store.noticeSigning(id)).toBe('github-secret');
  const shown = await (await one.PATCH(req({ name: '新名字' }, 'PATCH'), on(id))).text();
  expect(shown).toContain('"signed":true');
  expect(shown + JSON.stringify(await db.query('SELECT * FROM notices'))).not.toContain('github-secret');
  expect(await store.noticeSigning(id)).toBe('github-secret');

  const down = Object.assign(db, { connected: () => false });
  await expect(inbox.enqueueNotice(id, 'a', [{ title: 'a' }])).rejects.toThrow('not connected');
  Reflect.deleteProperty(down, 'connected');
});

it('来源可以在发之前才写正文、不符就取消，也可以不留聊天记录；出错的过一分钟再试，不堵后面的', async () => {
  const { SOURCES } = await import('@/lib/notices/sources');
  const { enqueue, listTargets, getOutgoing } = await import('@/lib/notices/outbox');
  const id = await add();
  const say = (text: string) => [{ type: 'text' as const, data: { text } }];
  const put = (key: string) => enqueue({ botId: 'tg', source: { kind: 'notice', id }, key, body: { message: say('排的时候'), targets: [group('1') as never], private: true }, expiresAt: Date.now() + HOUR });
  const before = { ...SOURCES.notice };
  let broken = true;
  SOURCES.notice.check = async ({ key }) => {
    if (key === 'x1' && broken) throw new Error('boom');
    return key === 'x2' ? 'changed' : null;
  };
  SOURCES.notice.compose = async ({ key }) => (key === 'x3' ? { message: say('发之前') } : null);
  SOURCES.notice.tell = { ...before.tell, by: 'email' };
  try {
    const rows = [await put('x1'), await put('x2'), await put('x3')];
    await deliver();
    expect(sent.map((x) => x.text)).toEqual(['发之前']);
    expect(await getOutgoing(rows[1])).toMatchObject({ status: 'cancelled', reason: 'changed' });
    expect((await listTargets([rows[0]])).get(rows[0])).toMatchObject([{ state: 'todo' }]);
    broken = false;
    await minute(START + 2 * MINUTE);
    expect(sent.map((x) => x.text)).toEqual(['发之前', '排的时候']);
    expect(JSON.stringify(await db.query('SELECT * FROM messages'))).not.toMatch(/发之前|排的时候/);
    // 没发成时只发邮件，不发到“有事通知哪里”
    respond = (to) => (to === '1' ? kicked : ok);
    sent = [];
    at(START + 4 * MINUTE);
    const failed = await put('x4');
    await deliver();
    expect((await listTargets([failed])).get(failed)).toMatchObject([{ state: 'blocked' }]);
    expect(sent).toEqual([]);
    // 退回旧版本时不认识的来源：取消掉，不堵后面的
    respond = () => ok;
    const unknown = await enqueue({ botId: 'tg', source: { kind: 'reminder' as never, id: 'r' }, key: '1', body: { message: say('不认识的'), targets: [group('1') as never] }, expiresAt: Date.now() + HOUR });
    at(START + 6 * MINUTE);
    await put('x5');
    await deliver();
    expect(await getOutgoing(unknown)).toMatchObject({ status: 'cancelled', reason: 'gone' });
    expect(sent.map((x) => x.text)).toEqual(['排的时候']);
  } finally {
    Object.assign(SOURCES.notice, before, { compose: undefined });
  }
});

const says = async (chat: string, text: string) => {
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  const { handleOptOut } = await import('@/lib/broadcast/opt-out');
  const event = { id: text, type: 'message', subType: 'private', platform: 'telegram', botId: 'tg', messageId: '1', timestamp: Date.now(), sender: { userId: chat, role: 'normal' }, content: [{ type: 'text', data: { text } }], rawContent: text, raw: {} };
  return handleOptOut(new TelegramBot(config('tg', 'telegram')), event as never);
};
const person = { type: 'private', id: '3', name: '小明' };

it('收件人退订以后不发，回他一句，列表上写是谁；回“订阅”就恢复；没在收的人照常聊天', async () => {
  const { listOptedOut } = await import('@/lib/notices/opt-outs');
  const id = await add({ targets: [person] });
  const who = async () => (await listOptedOut(await store.listNotices('alice'))).get(id);
  // 不在收件人里的人说这个词，照常交给机器人；号码只是一部分相同的也不算
  expect(await says('33', '退订')).toBe(false);
  expect(sent).toEqual([]);
  expect(await who()).toEqual([]);

  expect(await says('3', '退订')).toBe(true);
  expect(toOthers()).toEqual([{ to: '3', text: expect.stringContaining('自动消息') }]);
  expect(await who()).toEqual(['小明']);
  sent = [];
  await arrive(id, 'a');
  // 没有谁收到，不能写成已发出，也没有什么可补
  expect(sent).toEqual([]);
  expect(await results(id)).toMatchObject({ outcome: 'skipped', error: 'optedOut', canResend: false });

  expect(await says('3', '订阅')).toBe(true);
  at(START + 5 * MINUTE);
  sent = [];
  await arrive(id, 'b');
  expect(sent.map((x) => x.to)).toEqual(['3']);
  expect(await who()).toEqual([]);

  // 主人从收件人里去掉以后，最近收到过的人还能退订
  await one.PATCH(req({ targets: [group('1')] }, 'PATCH'), on(id));
  expect(await says('3', 'stop')).toBe(true);
});

it('补发又没成时不说成谁都没收到，写明是谁；攒着的那条写真正发出去的时间', async () => {
  const id = await add({ targets: [group('1'), group('2')] });
  respond = (to) => (to === '2' ? kicked : ok);
  await arrive(id, 'a');
  expect(await results(id)).toMatchObject({ outcome: 'partial', missed: ['群2'], canResend: true });
  for (let i = 1; i <= 2; i++) {
    at(START + i * HOUR * 1.5);
    sent = [];
    expect((await retry(req(), on(id))).status).toBe(200);
    await flush();
    expect(sent.filter((x) => x.to !== OWNER)).toEqual([]);
    expect(sent.find((x) => x.to === OWNER)!.text).toContain('只发出了一部分');
    // 时间写有人收到的那一次
    expect(await results(id)).toMatchObject({ at: START, outcome: 'partial', missed: ['群2'], canResend: true });
  }
  respond = () => ok;
  at(START + 4 * HOUR);
  await retry(req(), on(id));
  await flush();
  expect(await results(id)).toMatchObject({ outcome: 'ok', canResend: false });
  expect(await results(id)).not.toHaveProperty('missed');

  await arrive(id, 'b');
  at(START + 4 * HOUR + 5000);
  await arrive(id, 'c');
  await minute(START + 4 * HOUR + 2 * MINUTE);
  expect((await results(id))!.at).toBe(START + 4 * HOUR + 2 * MINUTE);

  // 发到一半机器人停了：后面的没收到，不能写成已发出
  respond = (to) => (to === '1' ? ok : { ok: false, description: 'Too Many Requests: retry after 30' });
  at(START + 6 * HOUR);
  await arrive(id, 'd');
  await db.execute("UPDATE bots SET enabled = 0 WHERE id = 'tg'");
  await minute(START + 6 * HOUR + 2 * MINUTE);
  expect(await results(id)).toMatchObject({ outcome: 'partial', missed: ['群2'] });
});

it('还没执行数据库迁移时，定时消息和页面照常', async () => {
  await db.execute('ALTER TABLE notices RENAME TO notices_gone');
  await db.execute('ALTER TABLE notice_events RENAME TO events_gone');
  try {
    await minute(START + MINUTE);
    expect(await data.countOwned('scheduled_tasks', 'alice')).toBe(0);
    expect((await create(req({ kind: 'hook', botId: 'tg', name: '报名', config: {}, targets: [group('1')] }))).status).toBe(503);
    expect((await one.GET(req({}, 'GET'), on('notice_x'))).status).toBe(404);
  } finally {
    await db.execute('ALTER TABLE notices_gone RENAME TO notices');
    await db.execute('ALTER TABLE events_gone RENAME TO notice_events');
  }
});
