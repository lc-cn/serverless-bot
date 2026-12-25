import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/lib/bots/chat-menu';
import type { WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig, Message } from '@/types';

/** 公众号的菜单、图片、语音和扫码，以及没有认证时怎么办 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-wechat-'));
const session = vi.hoisted(() => ({ id: 'alice' }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

type Call = { path: string; body: any; type: string };
let calls: Call[] = [];
let respond: (call: Call) => object;
const paths = () => calls.map((c) => c.path);
const DENIED = { errcode: 48001, errmsg: 'api unauthorized' };

let adapter: import('@/adapters/wechat-mp').WechatMpAdapter;
let menuApi: typeof import('@/app/api/bots/[bot_id]/menu/route');
let abilitiesApi: typeof import('@/app/api/bots/[bot_id]/wechat-abilities/route');
let passive: typeof import('@/lib/runtime/wechat-mp-passive-context').wechatMpPassiveReplyStorage;
let rememberCanSend: typeof import('@/lib/runtime/wechat-mp-late').rememberCanSend;
let imageUrl: string;
let count = 0;
const config = (id: string, platform = 'wechat_mp') =>
  ({ id, platform, name: id, enabled: true, ownerId: 'alice', config: { appId: `app-${id}`, appSecret: 's', token: 'T' }, createdAt: 1, updatedAt: 1 }) as unknown as BotConfig;
/** 每个测试用新的机器人，免得互相影响 */
const newBot = () => adapter.createBot(config(`b${++count}`));

beforeAll(async () => {
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(name, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/cgi-bin/', '');
    if (path === 'stable_token') return Response.json({ access_token: 'tok', expires_in: 7200 });
    const type = new Headers(init.headers).get('content-type') ?? '';
    const call = { path, type, body: type.includes('json') ? JSON.parse(String(init.body)) : init.body };
    calls.push(call);
    return Response.json(respond(call));
  });
  const { db } = await import('@/lib/data-layer');
  await (await import('@/lib/database/sql-migrate')).runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  const data = await import('@/lib/persistence/data');
  await data.saveBot(config('shop'));
  await data.saveBot(config('dc', 'discord'));
  const { saveReplyImage } = await import('@/lib/bots/reply-images');
  imageUrl = `https://bot.test/api/reply-images/${await saveReplyImage(config('shop'), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]))}`;
  adapter = new (await import('@/adapters/wechat-mp')).WechatMpAdapter();
  menuApi = await import('@/app/api/bots/[bot_id]/menu/route');
  abilitiesApi = await import('@/app/api/bots/[bot_id]/wechat-abilities/route');
  passive = (await import('@/lib/runtime/wechat-mp-passive-context')).wechatMpPassiveReplyStorage;
  ({ rememberCanSend } = await import('@/lib/runtime/wechat-mp-late'));
});
beforeEach(() => {
  calls = [];
  session.id = 'alice';
  respond = () => ({ errcode: 0 });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const parse = (fields: object) => adapter.parseEvent('b', { FromUserName: 'o', ToUserName: 'gh', CreateTime: '1', MsgId: '9', ...fields }, {}) as Promise<any>;

it('语音带着转好的文字时按文字处理，没有时照旧', async () => {
  expect(await parse({ MsgType: 'voice', MediaId: 'm', Recognition: '你们几点营业。' })).toMatchObject({ rawContent: '你们几点营业', content: [{ type: 'audio' }] });
  expect(await parse({ MsgType: 'voice', MediaId: 'm', Recognition: '' })).toMatchObject({ rawContent: '[语音]' });
});

it('位置和链接带上能回答问题的内容', async () => {
  expect((await parse({ MsgType: 'location', Label: '人民路 1 号', Location_X: '31.2', Location_Y: '121.5' })).rawContent).toBe('[位置] 人民路 1 号，纬度 31.2，经度 121.5');
  expect((await parse({ MsgType: 'link', Title: '标题', Description: '说明', Url: 'https://a.test' })).rawContent).toBe('[链接] 标题\n说明\nhttps://a.test');
});

it('点我们发布的菜单等于说了那句话，其他来源的菜单仍是事件', async () => {
  expect(await parse({ MsgType: 'event', Event: 'CLICK', EventKey: 'say:营业时间' })).toMatchObject({ type: 'message', subType: 'private', rawContent: '营业时间', sender: { userId: 'o' } });
  expect(await parse({ MsgType: 'event', Event: 'CLICK', EventKey: 'V1001' })).toMatchObject({ type: 'notice', extra: { event_type: 'CLICK', event_key: 'V1001' } });
});

it('扫码带上参数，位置上报不当成对方在说话', async () => {
  expect((await parse({ MsgType: 'event', Event: 'subscribe', EventKey: 'qrscene_poster', Ticket: 't' })).extra).toMatchObject({ scene: 'poster' });
  expect((await parse({ MsgType: 'event', Event: 'SCAN', EventKey: 'poster' })).extra).toMatchObject({ scene: 'poster' });
  expect((await parse({ MsgType: 'event', Event: 'subscribe', EventKey: '' })).extra).not.toHaveProperty('scene');
  expect(await parse({ MsgType: 'event', Event: 'LOCATION', Latitude: '1' })).toMatchObject({ recordOnly: true });
});

const image = (): Message => [{ type: 'image', data: { url: imageUrl } }];
const respondWith = async (bot: ReturnType<typeof newBot>, ...messages: Message[]) => {
  const store: WechatMpPassiveReplyStore = { inboundFields: { FromUserName: 'o', ToUserName: 'gh' }, token: 'T', appId: 'app', encodingAESKey: '', encrypted: false, open: true };
  return passive.run(store, async () => {
    for (const m of messages) expect(await bot.sendMessage({ type: 'private', userId: 'o' }, m)).toMatchObject({ success: true });
    return String(adapter.getWebhookResponse().body);
  });
};

it('随响应回复单独一张图片：传到微信后直接显示，传过的不再传', async () => {
  const bot = newBot();
  respond = () => ({ media_id: 'MEDIA' });
  expect(await respondWith(bot, image())).toContain('<MsgType><![CDATA[image]]></MsgType>\n<Image><MediaId><![CDATA[MEDIA]]></MediaId></Image>');
  expect(calls[0]).toMatchObject({ path: 'media/upload', type: expect.stringContaining('multipart/form-data; boundary=') });
  expect(String(calls[0].body)).toContain('name="media"; filename="image.jpg"');
  await respondWith(bot, image());
  expect(paths()).toEqual(['media/upload']);
  // 后面又说了一句，一次响应只能带一条，改成文字
  expect(await respondWith(bot, image(), [{ type: 'text', data: { text: '看这张' } }])).toContain('看这张');
});

it('图片传不上去时用卡片，过一会儿才再试', async () => {
  const bot = newBot();
  respond = () => ({ errcode: 40164, errmsg: 'invalid ip 1.2.3.4' });
  expect(await respondWith(bot, image())).toContain('<MsgType><![CDATA[news]]></MsgType>');
  expect(await respondWith(bot, image())).toContain('<MsgType><![CDATA[news]]></MsgType>');
  expect(paths()).toEqual(['media/upload']);
});

it('图片、短句和一个打开网页的按钮：点卡片打开网页', async () => {
  const xml = await respondWith(newBot(), [
    { type: 'image', data: { url: imageUrl } },
    { type: 'text', data: { text: '新品上架' } },
    { type: 'buttons', data: { buttons: [{ text: '去看看', url: 'https://shop.test/new' }] } },
  ]);
  expect(xml).toContain(`<Title><![CDATA[新品上架]]></Title><Description><![CDATA[去看看 ›]]></Description><PicUrl><![CDATA[${imageUrl}]]></PicUrl><Url><![CDATA[https://shop.test/new]]></Url>`);
});

it('认证的公众号主动发图片：先发图，再发文字；没有权限时不去传图', async () => {
  const bot = newBot();
  respond = (c) => (c.path === 'media/upload' ? { media_id: 'MEDIA' } : { errcode: 0 });
  const message: Message = [...image(), { type: 'text', data: { text: '你好' } }];
  const to = { type: 'private' as const, userId: 'o' };
  expect(await bot.sendMessage(to, message)).toMatchObject({ success: true });
  expect(calls.slice(1).map((c) => c.body)).toEqual([
    { touser: 'o', msgtype: 'image', image: { media_id: 'MEDIA' } },
    { touser: 'o', msgtype: 'text', text: { content: '你好' } },
  ]);

  calls = [];
  const plain = newBot();
  await rememberCanSend(plain.id, 'no');
  respond = () => DENIED;
  expect(await plain.sendMessage(to, message)).toMatchObject({ success: false });
  expect(paths()).toEqual(['message/custom/send']);
  expect(calls[0].body.text.content).toBe(`你好\n<a href="${imageUrl}">查看图片</a>`);
});

const MENU: MenuItem[] = [
  { name: '常见问题', do: 'group', items: [{ name: '营业时间', do: 'say', text: '你们几点营业？' }, { name: '扫一扫', do: 'keep', raw: { type: 'scancode_push', key: 'k' } }] },
  { name: '官网', do: 'open', url: 'https://shop.test' },
  { name: '小程序', do: 'mini', appId: 'wx1', path: 'pages/index', url: 'https://shop.test' },
];
const route = (id = 'shop') => ({ params: Promise.resolve({ bot_id: id }) });
const readMenu = async (id?: string) => (await (await menuApi.GET(new NextRequest('http://t/api'), route(id))).json()).menu;
const publish = async (items: unknown, id?: string) => {
  const res = await menuApi.PUT(new NextRequest('http://t/api', { method: 'PUT', body: JSON.stringify({ items }) }), route(id));
  return { status: res.status, body: await res.json() };
};

it('菜单发布后再读回来还是一样，不认识的项原样留着；空的就是删除', async () => {
  expect(await publish(MENU)).toMatchObject({ status: 200 });
  const { path, body } = calls[0];
  expect(path).toBe('menu/create');
  expect(body.button[0]).toEqual({ name: '常见问题', sub_button: [{ type: 'click', name: '营业时间', key: 'say:你们几点营业？' }, { type: 'scancode_push', key: 'k', name: '扫一扫' }] });

  // 读回来时子项包在 list 里
  const button = body.button.map((b: any) => (b.sub_button ? { ...b, sub_button: { list: b.sub_button } } : b));
  respond = (c) => (c.path === 'menu/get' ? { menu: {} } : { is_menu_open: 1, selfmenu_info: { button } });
  const menu = await readMenu();
  expect(menu).toMatchObject({ canEdit: true, items: MENU.map((x) => (x.do === 'group' ? { ...x, items: [x.items[0], { name: '扫一扫', do: 'keep' }] } : x)) });
  calls = [];
  respond = () => ({ errcode: 0 });
  await publish(menu.items);
  expect(calls[0].body.button[0].sub_button[1]).toEqual({ type: 'scancode_push', key: 'k', name: '扫一扫' });

  await publish([]);
  expect(paths().at(-1)).toBe('menu/delete');
});

it('没有认证的公众号：看得到现在的菜单，不能改；还没有菜单时可以加', async () => {
  respond = (c) => (c.path === 'menu/get' ? DENIED : { is_menu_open: 1, selfmenu_info: { button: [{ type: 'news', name: '文章', value: 'x' }] } });
  expect(await readMenu()).toEqual({ canEdit: false, items: [{ name: '文章', do: 'say', text: '' }] });
  respond = (c) => (c.path === 'menu/get' ? { errcode: 46003, errmsg: 'menu no exist' } : { is_menu_open: 0 });
  expect(await readMenu()).toEqual({ canEdit: true, items: [] });
  // 停用的菜单，能改的人也看得到
  respond = (c) => (c.path === 'menu/get' ? { menu: {} } : { is_menu_open: 0, selfmenu_info: { button: [{ type: 'view', name: '官网', url: 'https://a.test' }] } });
  expect(await readMenu()).toMatchObject({ canEdit: true, items: [{ name: '官网' }] });
  respond = () => DENIED;
  expect(await readMenu()).toEqual({ canEdit: false, items: [] });
  respond = () => ({ errcode: 40164, errmsg: 'invalid ip 1.2.3.4' });
  expect(await readMenu()).toMatchObject({ canEdit: false, error: expect.stringContaining('40164') });
});

it('菜单没填好不发布，微信不接受时说明原因，别人的和没有菜单的平台都不行', async () => {
  const bad: unknown[] = [
    [{ name: '', do: 'say', text: 'x' }],
    [{ name: '名字太长了', do: 'say', text: 'x' }],
    [{ name: '官网', do: 'open', url: 'javascript:alert(1)' }],
    [{ name: '说', do: 'say', text: '字'.repeat(41) }],
    [{ name: '组', do: 'group', items: [] }],
    Array.from({ length: 4 }, () => ({ name: '说', do: 'say', text: 'x' })),
    [{ name: '组', do: 'group', items: [{ name: '组', do: 'group', items: [] }] }],
  ];
  for (const items of bad) expect((await publish(items)).status).toBe(400);
  expect(calls).toEqual([]);
  respond = () => DENIED;
  expect(await publish(MENU)).toMatchObject({ status: 502, body: { error: expect.stringContaining('48001') } });
  expect((await publish(MENU, 'dc')).status).toBe(404);
  session.id = 'bob';
  expect((await publish(MENU)).status).toBe(403);
});

it('查公众号能用哪些功能', async () => {
  const check = async (id = 'shop') => (await (await abilitiesApi.GET(new NextRequest('http://t/api'), route(id))).json()).abilities;
  respond = () => DENIED;
  expect(await check()).toEqual({ menu: false, push: false });
  respond = (c) => (c.path === 'menu/get' ? { menu: {} } : { errcode: 40003, errmsg: 'invalid openid' });
  expect(await check()).toEqual({ menu: true, push: true });
  respond = () => ({ errcode: 40164, errmsg: 'invalid ip 1.2.3.4' });
  expect(await check()).toMatchObject({ error: expect.stringContaining('1.2.3.4') });
  expect(await check('dc')).toBeNull();
});

it('确定能用客服消息时才显示正在输入，显示不出来也不影响回答', async () => {
  const event = await parse({ MsgType: 'text', Content: '在吗' });
  const show = async (can?: 'yes' | 'no') => {
    const bot = newBot();
    if (can) await rememberCanSend(bot.id, can);
    calls = [];
    bot.startTyping(event)();
    await new Promise((r) => setTimeout(r, 20));
    return calls.map((c) => c.body);
  };
  expect(await show()).toEqual([]);
  expect(await show('no')).toEqual([]);
  respond = () => ({ errcode: 45081, errmsg: 'already typing' });
  expect(await show('yes')).toEqual([{ touser: 'o', command: 'Typing' }]);
});
