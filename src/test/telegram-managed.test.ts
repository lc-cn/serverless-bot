import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 在 Telegram 里一键创建机器人。只替换 Telegram 的接口；重点是别人领不走 */

const me = vi.hoisted(() => ({ id: 'alice', role: 'MEMBER' as 'MEMBER' | 'ADMIN' }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: me.id, permissions: me.role === 'ADMIN' ? ['system:platform_settings'] : SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-tg-managed-'));
const MANAGER = '999:manager-token';
const calls: { token: string; method: string; body: any }[] = [];
/** 管理机器人在 Telegram 那边的样子 */
const telegram = { canManage: true, url: '', secret: '', tokenFails: false };
let route: typeof import('@/app/api/telegram-managed/route');
let admin: typeof import('@/app/api/admin/telegram-manager/route');
let hook: typeof import('@/app/api/webhook/telegram-manager/route').POST;
let db: typeof import('@/lib/data-layer').db;
let kv: ReturnType<typeof import('@/lib/data-layer').getKvRedis>;
let bots: typeof import('@/lib/persistence/data').getBotsByPlatform;
let updateId = 1;

const update = (message: object, secret = telegram.secret) =>
  hook(new NextRequest('http://x/api/webhook/telegram-manager', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify({ update_id: updateId++, message }) }));
const person = (id: number) => ({ from: { id, is_bot: false, first_name: `P${id}`, language_code: 'zh-hans' }, chat: { id, type: 'private' } });
const press = (id: number, url: string) => update({ ...person(id), text: `/start ${new URL(url).searchParams.get('start')}` });
const make = (id: number, botId: number) => update({ ...person(id), managed_bot_created: { bot: { id: botId, is_bot: true, first_name: '小店', username: `shop${botId}_bot` } } });
const said = (id: number) => calls.filter((c) => c.method === 'sendMessage' && c.token === MANAGER && c.body.chat_id === id).map((c) => c.body);
const pinOf = (id: number) => said(id).map((b) => b.reply_markup?.inline_keyboard?.[0][0].copy_text?.text).filter(Boolean).pop() as string;
const as = (id: string) => void (me.id = id);
const post = (fresh = false) => route.POST(new NextRequest(`http://x/api/telegram-managed${fresh ? '?fresh=1' : ''}`, { method: 'POST' }));
const begin = async (fresh = false) => (await (await post(fresh)).json()).url as string;
const state = async () => (await route.GET()).json();
const enter = async (pin: string) => {
  const res = await route.PUT(new NextRequest('http://x/api/telegram-managed', { method: 'PUT', body: JSON.stringify({ pin }) }));
  return { status: res.status, ...(await res.json()) };
};
const notThis = (pin: string) => (pin === '000000' ? '111111' : '000000');
const save = (token = MANAGER) => admin.PUT(new NextRequest('http://x/api/admin/telegram-manager', { method: 'PUT', body: JSON.stringify({ token }) }));
const tokenReads = () => calls.filter((c) => c.method === 'getManagedBotToken');

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [, token, method] = /\/bot([^/]+)\/(\w+)$/.exec(new URL(url).pathname)!;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ token, method, body });
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (token === MANAGER) {
      if (method === 'getMe') return ok({ id: 999, username: 'maker_bot', can_manage_bots: telegram.canManage });
      if (method === 'getWebhookInfo') return ok({ url: telegram.url });
      if (method === 'setWebhook') Object.assign(telegram, { url: body.url, secret: body.secret_token });
      if (method === 'deleteWebhook') telegram.url = '';
      if (method === 'getManagedBotToken') return telegram.tokenFails ? Response.json({ ok: false, description: 'Bad Request' }) : ok(`${body.user_id}:secret-${body.user_id}`);
      return ok(true);
    }
    if (token.startsWith('404:')) return Response.json({ ok: false, description: 'Unauthorized' }, { status: 401 });
    if (method === 'getMe') return ok({ id: 1, first_name: '小店客服', username: 'x_bot' });
    if (method === 'getWebhookInfo') return ok({ url: '' });
    return ok(true);
  });
  ({ db } = await import('@/lib/data-layer'));
  kv = (await import('@/lib/data-layer')).getKvRedis();
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'gina', 'hank'])
    await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', 'a', 1, '2026-01-01', '2026-01-01')`);
  route = await import('@/app/api/telegram-managed/route');
  admin = await import('@/app/api/admin/telegram-manager/route');
  hook = (await import('@/app/api/webhook/telegram-manager/route')).POST;
  bots = (await import('@/lib/persistence/data')).getBotsByPlatform;
});
beforeEach(() => void (calls.length = 0));
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('管理员填 Token：只有管理员能填，核对过才保存，加密存，不返回', async () => {
  const { listAddBotPlatforms } = await import('@/lib/bots/add-bot-platforms');
  const offered = async () => (await listAddBotPlatforms({ permissions: [] })).find((p) => p.platform === 'telegram')?.create;
  expect(await offered()).toBe(false);
  expect((await post()).status).toBe(404);
  expect((await save()).status).toBe(403);
  expect((await admin.GET()).status).toBe(403);

  me.role = 'ADMIN';
  expect((await save('not a token')).status).toBe(400);
  expect((await save('404:gone')).status).toBe(400);
  telegram.canManage = false;
  expect((await (await save()).json()).error).toContain('Bot Management Mode');
  telegram.canManage = true;
  telegram.url = 'https://elsewhere.test/hook';
  expect((await (await save()).json()).error).toContain('用在别的地方');
  expect(calls.some((c) => c.method === 'setWebhook')).toBe(false);
  telegram.url = '';
  const saved = await (await save()).text();
  expect(JSON.parse(saved)).toEqual({ manager: { username: 'maker_bot', state: 'ready' } });
  expect(telegram.url).toBe('https://bot.test/api/webhook/telegram-manager');
  me.role = 'MEMBER';

  const row = await db.queryOne<{ settings_json: string }>("SELECT settings_json FROM platform_settings WHERE id = 'telegram_manager'");
  expect(row!.settings_json).not.toContain('manager-token');
  expect(row!.settings_json).not.toContain(telegram.secret);
  const { encryptStoredCredentials } = await import('@/lib/persistence/encrypt-credentials');
  expect((await encryptStoredCredentials()).failed).toEqual([]);
  expect(await offered()).toBe(true);
});

it('不是 Telegram 发来的不处理', async () => {
  const url = await begin();
  for (const secret of ['', 'guess']) expect((await update({ ...person(1), text: `/start ${new URL(url).searchParams.get('start')}` }, secret)).status).toBe(401);
  expect(await state()).toEqual({ state: 'waiting' });
});

it('从头到尾：点开始，建好，填确认码，Token 不经过浏览器', async () => {
  const url = await begin();
  expect(url).toMatch(/^https:\/\/t\.me\/maker_bot\?start=[\w-]{22}$/);
  expect(await begin()).toBe(url); // 刷新页面还是同一个
  await press(1, url);
  expect(said(1)[0].reply_markup.keyboard[0][0].request_managed_bot.suggested_username).toMatch(/^[a-z][a-z0-9_]{3,30}bot$/);
  expect(await state()).toEqual({ state: 'opened' });
  await make(1, 501);
  const pin = pinOf(1);
  expect(pin).toMatch(/^\d{6}$/);
  await make(1, 501); // Telegram 又发了一次
  expect(pinOf(1)).toBe(pin);
  const seen = await state();
  expect(seen).toEqual({ state: 'made' }); // 不含确认码和机器人的名字

  expect(await enter(notThis(pin))).toMatchObject({ status: 400, error: expect.stringContaining('确认码不对') });
  expect(tokenReads()).toEqual([]);
  const [a, b] = await Promise.all([enter(pin), enter(pin)]); // 连点两次
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  const mine = await bots('telegram', 'alice');
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ name: '小店客服', config: { accessToken: '501:secret-501' } });
  expect(JSON.stringify([a, b, await state()])).not.toContain('secret-501');
  expect(await state()).toEqual({ state: 'done', botId: mine[0].id });
  expect(calls.find((c) => c.token.startsWith('501:') && c.method === 'setWebhook')?.body.url).toBe(`https://bot.test/api/webhook/telegram/${mine[0].id}`);
  // 刚接好就刷新了页面（数量正好满了也一样）；再加一个要用新的链接
  expect(await (await post()).json()).toEqual({ doneBotId: mine[0].id });
  expect(await begin(true)).not.toBe(url);
});

it('bob 把自己的链接骗 11 号去点：确认码只有 11 号收到，bob 猜不出来，也取不到 Token', async () => {
  as('bob');
  await press(11, await begin());
  await make(11, 511);
  const pin = pinOf(11);
  expect(calls.filter((c) => JSON.stringify(c.body).includes(pin)).every((c) => c.body.chat_id === 11)).toBe(true);
  // 一起猜也不能多猜
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await enter(notThis(pin))).error);
  expect(tries[5]).toContain('失效');
  expect((await enter(pin)).status).toBe(400); // 猜完以后，对的也没用
  expect(tokenReads()).toEqual([]);
  expect(await bots('telegram', 'bob')).toEqual([]);

  // 11 号自己来接，不用再建一个
  as('carol');
  await press(11, await begin());
  expect(pinOf(11)).not.toBe(pin);
  expect(await enter(pinOf(11))).toMatchObject({ state: 'done' });
  expect((await bots('telegram', 'carol'))[0].config.accessToken).toBe('511:secret-511');
});

it('别人的确认码、别人的进度，在自己的账号里都没有用', async () => {
  as('dave');
  await press(21, await begin());
  await make(21, 521);
  const pin = pinOf(21);
  as('bob');
  expect(await state()).not.toMatchObject({ state: 'made' });
  expect((await enter(pin)).status).toBe(400);
  await begin();
  expect((await enter(pin)).status).toBe(400);
  expect(tokenReads()).toEqual([]);
  as('dave');
  expect(await enter(pin)).toMatchObject({ state: 'done' });
});

it('一个链接只认第一个 Telegram 账号；第二个建的不算在里面', async () => {
  as('erin');
  const url = await begin();
  await press(31, url);
  await press(32, url);
  expect(said(32).pop()!.text).toContain('别的 Telegram 账号');
  await make(32, 532);
  expect(pinOf(32)).toBeUndefined();
  expect(await state()).toEqual({ state: 'opened' });
  await make(31, 531);
  expect(await state()).toEqual({ state: 'made' });
  // 被别人先点了也能换一个，原来的作废
  const next = await begin(true);
  expect(next).not.toBe(url);
  await press(31, url);
  expect(said(31).pop()!.text).toContain('失效');
  await press(31, next);
  expect(said(31).at(-1)!.reply_markup.keyboard).toBeDefined(); // 上次建的不想用，可以再建
});

it('换成另一个机器人后，旧的确认码不能用', async () => {
  as('erin');
  const before = (await import('@/lib/data-layer')).getKvRedis();
  const old = ((await before.get<any>('tg-managed:user:erin')) as any).made.pin;
  await make(31, 533);
  const pin = pinOf(31);
  if (pin !== old) expect((await enter(old)).status).toBe(400);
  await enter(pin);
  expect((await bots('telegram', 'erin'))[0].config.accessToken).toBe('533:secret-533');
});

it('改 Token、换主人的通知，群里的、转发来的、机器人发的都不当成刚建好', async () => {
  as('frank');
  await press(41, await begin());
  const bot = { id: 541, is_bot: true, username: 'shop541_bot' };
  await hook(new NextRequest('http://x', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': telegram.secret }, body: JSON.stringify({ update_id: 1, managed_bot: { user: { id: 41 }, bot } }) }));
  await update({ ...person(41), chat: { id: -100, type: 'supergroup' }, managed_bot_created: { bot } });
  await update({ ...person(41), from: { id: 41, is_bot: true }, managed_bot_created: { bot } });
  await update({ ...person(41), text: '/start', reply_to_message: { managed_bot_created: { bot } } });
  expect(await state()).toEqual({ state: 'opened' });
});

it('取不到 Token 或数量满了时说清楚，还能再试', async () => {
  as('frank');
  await make(41, 541);
  const pin = pinOf(41);
  telegram.tokenFails = true;
  expect((await enter(pin)).error).toContain('没有从 Telegram 取到');
  telegram.tokenFails = false;
  await db.execute("UPDATE platform_settings SET settings_json = '{\"maxBotsPerUser\":1}' WHERE id = 'default'");
  (await import('@/lib/platform-settings')).invalidatePlatformSettingsCache();
  expect(await enter(pin)).toMatchObject({ state: 'done' });
  expect(await (await post()).json()).toMatchObject({ doneBotId: expect.any(String) });
  expect((await post(true)).status).toBe(403); // 满了就不让白跑一趟
});

it('过期、用过的链接和闲聊只给提示，KV 出错时让 Telegram 重发', async () => {
  as('gina');
  const url = await begin();
  await kv.del('tg-managed:user:gina');
  await press(51, url);
  expect(said(51).pop()!.text).toContain('失效');
  await update({ ...person(51), text: '你好' });
  expect(said(51).pop()!.text).toContain('添加机器人');
  await make(51, 551);
  expect(said(51).pop()!.text).toContain('还没有接到');
  expect(await state()).toEqual({ state: 'over' });

  const broken = vi.spyOn(Object.getPrototypeOf(kv) === Object.prototype ? kv : Object.getPrototypeOf(kv), 'set').mockRejectedValue(new Error('down'));
  const res = await make(51, 552);
  broken.mockRestore();
  expect(res.status).toBe(500);
});

it('同一个陌生人发得太多就不再理', async () => {
  for (let i = 0; i < 10; i++) await update({ ...person(61), text: 'hi' });
  expect(said(61)).toHaveLength(5);
});

it('拿到确认码以后快到时间了，刷新也不作废；过了 30 分钟，换链接也不能再接', async () => {
  as('hank');
  await press(71, await begin());
  await make(71, 571);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 25 * 60_000);
  await begin();
  expect(await state()).toEqual({ state: 'made' });
  await press(71, await begin(true));
  clock.mockReturnValue(now + 29 * 60_000);
  const pin = pinOf(71);
  clock.mockReturnValue(now + 31 * 60_000);
  expect((await enter(pin)).status).toBe(400);
  clock.mockRestore();
  expect(tokenReads()).toEqual([]);
});

it('已经用 Token 接过的同一个机器人，不会再接一遍', async () => {
  as('gina');
  await press(81, await begin(true));
  const { createBot } = await import('@/lib/bots/create-bot');
  const first = (await createBot({ id: 'gina' }, { platform: 'telegram', config: { accessToken: '581:old' } })) as any;
  await make(81, 581);
  calls.length = 0;
  const pin81 = (await kv.get<any>('tg-managed:user:gina'))!.made.pin;
  expect(await enter(pin81)).toMatchObject({ state: 'done', botId: first.bot.id });
  // 晚到的、过了 30 分钟的创建通知不算
  await update({ ...person(82), date: Math.floor(Date.now() / 1000) - 31 * 60, managed_bot_created: { bot: { id: 582, username: 'late_bot' } } });
  expect(said(82)).toEqual([]);
  expect((await bots('telegram', 'gina')).map((b) => b.config.accessToken)).toEqual(['581:secret-581']);
});

it('存不进数据库时，Telegram 那边换回原来的密钥', async () => {
  me.role = 'ADMIN';
  const { secret } = telegram;
  const down = vi.spyOn(db, 'queryOne').mockRejectedValue(new Error('down'));
  await expect(save()).rejects.toThrow('down');
  down.mockRestore();
  expect(calls.some((c) => c.method.endsWith('Webhook'))).toBe(false);
  const broken = vi.spyOn(db, 'execute').mockRejectedValue(new Error('down'));
  await expect(save()).rejects.toThrow('down');
  broken.mockRestore();
  me.role = 'MEMBER';
  expect(telegram.secret).toBe(secret);
});

it('停用后不再提供，原来的推送也不认', async () => {
  me.role = 'ADMIN';
  const secret = telegram.secret;
  expect(await (await admin.DELETE(new NextRequest('http://x', { method: 'DELETE' }))).json()).toEqual({ manager: null });
  me.role = 'MEMBER';
  expect(telegram.url).toBe('');
  as('hank');
  expect((await post()).status).toBe(404);
  expect((await update({ ...person(1), text: 'hi' }, secret)).status).toBe(401);
});
