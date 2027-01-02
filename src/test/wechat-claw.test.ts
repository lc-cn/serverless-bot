import { createCipheriv } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 管理员扫码接上自己的微信，聊天、提醒，送不到时从别处告诉他。只替换微信的接口 */

const later = vi.hoisted(() => [] as (() => unknown)[]);
const me = vi.hoisted(() => ({ id: 'alice', admin: true }));
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: me.id, permissions: (me.admin ? SYSTEM_ROLES.ADMIN : SYSTEM_ROLES.MEMBER).permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/customers/assistant', async (original) => ({ ...(await original<typeof import('@/lib/customers/assistant')>()), findBrain: async () => null }));

vi.setConfig({ testTimeout: 20_000 });
const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-claw-'));
type Call = { host: string; path: string; headers: Record<string, string>; body: any; query: URLSearchParams };
let calls: Call[] = [];
/** 二维码接下来的状态，最后一个一直重复 */
let statuses: object[] = [{ status: 'wait' }];
/** 等着被取走的消息；lost 是登录失效了 */
let inbox: object[] = [];
let lost = false;
/** Telegram 隔多久才回 */
let slow = 0;
let send: () => object = () => ({ ret: 0, message_id: 'S' });
const picture = Buffer.from('89504e470d0a1a0a0000', 'hex');
const KEY = '00112233445566778899aabbccddeeff';
const sentTo = (path: string) => calls.filter((c) => c.path === path);
const said = () => sentTo('/ilink/bot/sendmessage').map((c) => c.body.msg.item_list[0].text_item.text as string);
const telegram = () => sentTo('/bot9:t/sendMessage').map((c) => c.body.text as string);

let db: typeof import('@/lib/data-layer').db;
let bots: typeof import('@/lib/persistence/data').getBotsByPlatform;
let route: typeof import('@/app/api/claw-scan/route');
let home: typeof import('@/app/api/bots/[bot_id]/assistant/route');
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let seen: typeof import('@/lib/bots/webhook-seen').isWebhookSeen;

const flush = async () => {
  for (let run = later.shift(); run; run = later.shift()) await run();
};
const begin = async () => (await (await route.POST()).json()).id as string;
const ask = async (id: string, body: object = {}) => (await route.PUT(new NextRequest(`http://x/api/claw-scan?id=${id}`, { method: 'PUT', body: JSON.stringify({ timezone: 'Asia/Shanghai', ...body }) }))).json();
const until = async (id: string, want: object, body: object = {}) => {
  let first = body;
  return vi.waitFor(async () => {
    const reply = await ask(id, first);
    first = {};
    expect(reply).toMatchObject(want);
    return reply;
  }, 8_000);
};
const confirmed = (n: number, extra: object = {}) => ({ status: 'confirmed', bot_token: `token-${n}`, ilink_bot_id: `b${n}@im.bot`, ilink_user_id: 'u1@im.wechat', baseurl: 'https://ilinkai.weixin.qq.com', ...extra });
let n = 0;
const says = async (text: string, extra: object = {}) => {
  inbox.push({ message_id: String(BigInt('9007199254740993') + BigInt(++n)), from_user_id: 'u1@im.wechat', message_type: 1, create_time_ms: Date.now(), context_token: `c${n}`, item_list: [{ type: 1, text_item: { text } }], ...extra });
};
const answered = async (count: number) => {
  await vi.waitFor(async () => {
    await flush();
    expect(said().length).toBeGreaterThanOrEqual(count);
  }, 5_000);
  return said().at(-1)!;
};
const claw = async () => (await bots('wechat_claw', 'alice'))[0];
const params = async () => ({ params: Promise.resolve({ bot_id: (await claw()).id }) });

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('LONG_RUNNING', '1');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === '127.0.0.1') {
      const [, , , platform, bot_id] = pathname.split('/');
      return webhook(new NextRequest(url, { method: 'POST', headers: init.headers, body: init.body as string }), { params: Promise.resolve({ platform, bot_id }) });
    }
    const call = { host: hostname, path: pathname, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null, query: searchParams };
    calls.push(call);
    if (pathname.endsWith('/get_bot_qrcode')) return Response.json({ qrcode: 'Q', qrcode_img_content: 'https://liteapp.weixin.qq.com/q/abc' });
    if (pathname.endsWith('/get_qrcode_status')) return Response.json(statuses.length > 1 ? statuses.shift() : statuses[0]);
    if (pathname.endsWith('/getupdates')) {
      for (;;) {
        if (init.signal?.aborted) throw init.signal.reason;
        if (lost) return Response.json({ ret: -14, errcode: -14, errmsg: 'session timeout' });
        if (inbox.length) {
          // 编号比安全整数大，原样写成数字
          const text = JSON.stringify({ ret: 0, msgs: inbox.splice(0), get_updates_buf: `buf${n}` }).replace(/"message_id":"(\d+)"/g, '"message_id":$1');
          return new Response(text);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    if (pathname.endsWith('/sendmessage') && hostname.endsWith('weixin.qq.com')) return Response.json(send());
    if (pathname.endsWith('/getconfig')) return Response.json({ ret: 0, typing_ticket: 'T' });
    if (pathname.endsWith('/download')) {
      const cipher = createCipheriv('aes-128-ecb', Buffer.from(KEY, 'hex'), null);
      return new Response(Buffer.concat([cipher.update(picture), cipher.final()]));
    }
    if (hostname === 'api.telegram.org') await new Promise((resolve) => setTimeout(resolve, slow));
    if (hostname === 'api.telegram.org') return Response.json({ ok: true, result: { message_id: 1 } });
    return Response.json({ ret: 0 });
  });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', 'a', 1, '2026-01-01', '2026-01-01')`);
  route = await import('@/app/api/claw-scan/route');
  home = await import('@/app/api/bots/[bot_id]/assistant/route');
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  bots = (await import('@/lib/persistence/data')).getBotsByPlatform;
  seen = (await import('@/lib/bots/webhook-seen')).isWebhookSeen;
});
afterAll(async () => {
  const { removeBot } = await import('@/lib/bots/remove-bot');
  for (const bot of await bots('wechat_claw', 'alice')) await removeBot(bot);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('只有管理员看得到、接得了；不扫码直接填的不收', async () => {
  const { listAddBotPlatforms } = await import('@/lib/bots/add-bot-platforms');
  const names = async (permissions: string[]) => (await listAddBotPlatforms({ permissions })).map((p) => p.platform);
  expect(await names(SYSTEM_ROLES.ADMIN.permissions)).toContain('wechat_claw');
  expect(await names(SYSTEM_ROLES.MEMBER.permissions)).not.toContain('wechat_claw');
  me.admin = false;
  expect((await route.POST()).status).toBe(404);
  me.admin = true;
  const { POST } = await import('@/app/api/adapters/[platform]/bots/route');
  const body = { name: '', config: { botToken: 't', baseUrl: 'https://evil.test', userId: 'x' }, scanned: true };
  expect((await POST(new NextRequest('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ platform: 'wechat_claw' }) })).status).toBe(404);
  expect(await bots('wechat_claw', 'alice')).toEqual([]);
});

it('扫码、填手机上的数字、换机房，接好后认得是他本人，登录信息不给浏览器', async () => {
  statuses = [{ status: 'wait' }, { status: 'scaned_but_redirect', redirect_host: 'sh.ilinkai.weixin.qq.com' }, { status: 'need_verifycode' }];
  const id = await begin();
  expect(await until(id, { state: 'waiting', pin: 'ask' })).toMatchObject({ image: expect.stringContaining('data:image') });
  // 别人拿到编号也看不到
  me.id = 'bob';
  expect(await ask(id)).toEqual({ state: 'over' });
  me.id = 'alice';
  // 先填错，再填对
  await until(id, { pin: 'wrong' }, { code: '11' });
  statuses = [{ status: 'scaned' }];
  await until(id, { seen: true, pin: null }, { code: '42' });
  statuses = [confirmed(1)];
  const done = await until(id, { state: 'done' });
  expect(JSON.stringify(done)).not.toContain('token');
  expect(await ask(id)).toEqual(done);

  const asked = sentTo('/ilink/bot/get_qrcode_status');
  expect(asked[0].host).toBe('ilinkai.weixin.qq.com');
  expect(asked.at(-1)!.host).toBe('sh.ilinkai.weixin.qq.com');
  expect(asked.map((c) => c.query.get('verify_code')).filter(Boolean)).toEqual(['11', '42']);
  expect(asked[0].headers).toMatchObject({ 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': '196609' });

  const bot = await claw();
  expect(bot).toMatchObject({ id: done.botId, config: { botToken: 'token-1', userId: 'u1@im.wechat' } });
  expect(await seen(bot.id)).toBe(true);
  const { toPublicBot } = await import('@/lib/bots/bot-secrets');
  expect(JSON.stringify(toPublicBot(bot))).not.toMatch(/token-1|u1@/);
  const state = await (await home.GET(new NextRequest('http://x'), await params())).json();
  expect(state).toMatchObject({ on: true, person: { agreed: false, stale: false }, link: null, backup: null });
});

it('聊天里设提醒；别人发来的不收，直接打到接收地址的不认', async () => {
  await home.PATCH(new NextRequest('http://x', { method: 'PATCH', body: JSON.stringify({ agree: true }) }), await params());
  await flush();
  // 他还没说过话，那声“连好了”发不了，也不去试
  expect(said()).toEqual([]);
  await says('别人的话', { from_user_id: 'other@im.wechat' });
  await says('明天下午三点提醒我交电费');
  expect(await answered(1)).toContain('交电费');
  const [out] = sentTo('/ilink/bot/sendmessage');
  expect(out.headers).toMatchObject({ Authorization: 'Bearer token-1', AuthorizationType: 'ilink_bot_token' });
  expect(out.body).toMatchObject({ msg: { to_user_id: 'u1@im.wechat', context_token: `c${n}`, message_type: 2 }, base_info: { channel_version: expect.stringMatching(/^3\.0\.1\//) } });
  expect(await db.query('SELECT * FROM assistant_items')).toHaveLength(1);
  // 私事不进聊天记录
  expect(await db.query('SELECT * FROM messages')).toEqual([]);
  const forged = await webhook(new NextRequest('http://x', { method: 'POST', headers: { 'x-claw-signature': 'x' }, body: '{}' }), { params: Promise.resolve({ platform: 'wechat_claw', bot_id: (await claw()).id }) });
  expect(forged.status).toBe(401);
});

it('语音用微信转好的文字；图片能解开', async () => {
  const before = said().length;
  await says('', { item_list: [{ type: 3, voice_item: { text: '后天上午九点提醒我体检' } }] });
  expect(await answered(before + 1)).toContain('体检');
  const { WechatClawAdapter } = await import('@/adapters/wechat-claw');
  const adapter = new WechatClawAdapter();
  const event = (await adapter.parseEvent('x', { message_id: 1, from_user_id: 'u', item_list: [{ type: 2, image_item: { aeskey: KEY, media: { encrypt_query_param: 'a b' } } }] })) as any;
  const res = await adapter.createBot(await claw()).openImage(event.content[0].data, AbortSignal.timeout(1000));
  expect(Buffer.from(await res!.arrayBuffer())).toEqual(picture);
  expect(sentTo('/c2c/download')[0].query.get('encrypted_query_param')).toBe('a b');
});

const remind = async (text: string) => {
  const { addItem } = await import('@/lib/assistant/items');
  const { queueDueItems } = await import('@/lib/assistant/due');
  const { deliverOutgoing } = await import('@/lib/notices/deliver');
  const { personOfOwner } = await import('@/lib/assistant/people');
  const person = (await personOfOwner((await claw()).id, 'alice'))!;
  await addItem(person.id, `op-${text}`, { kind: 'todo', text, remindAt: Date.now() - 1000, occurrenceAt: Date.now() - 1000, nag: 'off' });
  await queueDueItems();
  await deliverOutgoing();
};
const targets = () => db.query<{ state: string; attempts: number }>('SELECT t.state, t.attempts FROM outgoing_targets t JOIN outgoing o ON o.id = t.outgoing_id ORDER BY o.created_at, o.id');

it('到点叫他，按钮写成能照着回的字', async () => {
  await remind('关煤气');
  const text = said().at(-1)!;
  expect(text).toContain('关煤气');
  expect(text).toMatch(/可以回：「做完了」/);
  const before = said().length;
  await says('做完了');
  await answered(before + 1);
  expect(await db.query("SELECT * FROM assistant_items WHERE state = 'done'")).toHaveLength(1);
});

it('微信不让发、或说发了却没给编号时，马上从他的另一个助手告诉他，不反复发', async () => {
  const { saveBot } = await import('@/lib/persistence');
  const { saveBotSettings, DEFAULT_BOT_SETTINGS } = await import('@/lib/bots/bot-settings');
  const { connectPerson, agree } = await import('@/lib/assistant/people');
  const tg = { id: 'tg', platform: 'telegram', name: '电报助手', enabled: true, ownerId: 'alice', config: { accessToken: '9:t', secret: 's' }, createdAt: 1, updatedAt: 1 };
  await saveBot(tg);
  await saveBotSettings('tg', { ...DEFAULT_BOT_SETTINGS, uses: ['self'] });
  await agree((await connectPerson(tg, 'alice', { peerId: '7', name: '我', timezone: 'Asia/Shanghai' })).person.id);
  expect(await (await home.GET(new NextRequest('http://x'), await params())).json()).toMatchObject({ backup: { kind: 'chat', platform: 'telegram', name: '电报助手' } });

  for (const [text, reply, state] of [['收快递', { ret: -2 }, 'blocked'], ['浇花', { ret: 0 }, 'unknown']] as const) {
    send = () => reply;
    const before = said().length;
    await remind(text);
    expect(said().length).toBe(before + 1);
    expect(telegram().at(-1)).toMatch(new RegExp(`${text}[^]*微信里没送到`));
    expect((await targets()).at(-1)).toMatchObject({ state, attempts: 1 });
  }
  expect(telegram()).toHaveLength(2);
  // 几轮撞在一起也只说一次
  slow = 300;
  const { deliverOutgoing } = await import('@/lib/notices/deliver');
  const first = remind('取衣服');
  await vi.waitFor(() => expect(said().at(-1)).toContain('取衣服'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await Promise.all([first, deliverOutgoing(), deliverOutgoing()]);
  slow = 0;
  expect(telegram().filter((x) => x.includes('取衣服'))).toHaveLength(1);
  send = () => ({ ret: 0, message_id: 'S' });
});

it('登录失效时说一声，页面上请他重新扫；再扫一次还是这个机器人，提醒都在', async () => {
  const { id } = await claw();
  lost = true;
  await vi.waitFor(async () => expect(await seen(id)).toBe(false), 5_000);
  await vi.waitFor(() => expect(telegram().at(-1)).toMatch(/掉线了[^]*\/adapter\/wechat_claw\//));
  const { listBotItems } = await import('@/lib/bots/bot-list');
  expect((await listBotItems([await claw()], 'zh-CN'))[0].state).toBe('address');

  lost = false;
  statuses = [confirmed(2, { ilink_user_id: 'u2@im.wechat' })];
  const scan = await begin();
  expect(await until(scan, { state: 'done' })).toEqual({ state: 'done', botId: id });
  expect(await seen(id)).toBe(true);
  expect(await bots('wechat_claw', 'alice')).toHaveLength(1);
  const before = said().length;
  await says('我还有什么事', { from_user_id: 'u2@im.wechat' });
  expect(await answered(before + 1)).toContain('交电费');
  expect(sentTo('/ilink/bot/getupdates').at(-1)!.headers.Authorization).toBe('Bearer token-2');

  // 当天又掉线，还要再说
  const told = telegram().length;
  lost = true;
  await vi.waitFor(() => expect(telegram().slice(told)).toEqual([expect.stringContaining('掉线了')]), 5_000);
  lost = false;
  statuses = [confirmed(3)];
  await until(await begin(), { state: 'done' });
});

it('设置被改乱了也不当成客人的话；数据库出一下错，消息不会丢', async () => {
  const { id } = await claw();
  const { updateBotSettings } = await import('@/lib/bots/bot-settings');
  await updateBotSettings(id, (old) => ({ ...old, uses: [] }));
  const before = said().length;
  await says('我还有什么事');
  expect(await answered(before + 1)).toContain('交电费');
  expect(await db.query('SELECT * FROM messages')).toEqual([]);

  const already = said().length;
  const real = db.queryOne.bind(db);
  let failed = 0;
  const broken = vi.spyOn(db, 'queryOne').mockImplementation(async (sql: string, args?: any) => {
    if (sql.includes('assistant_people') && !failed++) throw new Error('disk I/O error');
    return real(sql, args) as any;
  });
  await says('我还有什么事呀');
  await vi.waitFor(async () => {
    await flush();
    expect(said().length).toBeGreaterThan(already);
  }, 15_000);
  expect(failed).toBeGreaterThan(1);
  broken.mockRestore();
});

it('控制台改不了登录信息；地址不是腾讯的不连', async () => {
  const { mergeBotConfig } = await import('@/lib/bots/bot-secrets');
  expect(mergeBotConfig('wechat_claw', { baseUrl: 'a' }, { baseUrl: 'https://evil.test' })).toEqual({ baseUrl: 'a' });
  const { tencentUrl } = await import('@/adapters/wechat-claw/ilink');
  expect(['https://evilqq.com', 'http://a.qq.com', 'https://a.qq.com.evil.test', 'https://a.qq.com:8080', 'https://u@a.qq.com', 'nope'].map(tencentUrl)).toEqual(Array(6).fill(null));
  expect(tencentUrl('https://sz.weixin.qq.com/x')).toBe('https://sz.weixin.qq.com');
});
