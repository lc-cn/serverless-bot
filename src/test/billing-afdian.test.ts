import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-afdian-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

// 整个文件下的单比一个人一刻钟能下的多
vi.mock('@/lib/security/rate-limit', async (load) => ({ ...(await load<object>()), allowCheckout: async () => true }));

const DAY = 86_400_000;
const TOKEN = 'tok_secret';
const CONSIGNEE = '收货人张三';

let db: typeof import('@/lib/data-layer').db;
let plan: typeof import('@/lib/billing/plan');
let settings: typeof import('@/lib/billing/billing-settings');
let store: typeof import('@/lib/billing/orders/store');
let admin: typeof import('@/lib/billing/orders/admin');
let run: typeof import('@/lib/billing/run');
let rec: typeof import('@/lib/billing/orders/reconcile');
let form: import('@/lib/billing/billing-settings').BillingSettings;
let key = '';

/** 爱发电那边的付款，新的在前 */
let paid: Record<string, unknown>[] = [];
let down = false;
let requests: Record<string, unknown>[] = [];
let trade = 0;

function pay(over: { remark?: string; plan?: string; month?: number; amount?: string; status?: number } = {}) {
  const order = {
    out_trade_no: `2026${String(++trade).padStart(8, '0')}`,
    user_id: 'u',
    plan_id: over.plan ?? 'planM',
    month: over.month ?? 1,
    total_amount: over.amount ?? '29.00',
    status: over.status ?? 2,
    remark: over.remark ?? '',
    address_person: CONSIGNEE,
  };
  paid.unshift(order);
  return order.out_trade_no;
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  // 经代理时不走 globalThis.fetch
  vi.stubEnv('HTTPS_PROXY', '');
  vi.stubEnv('HTTP_PROXY', '');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  plan = await import('@/lib/billing/plan');
  settings = await import('@/lib/billing/billing-settings');
  store = await import('@/lib/billing/orders/store');
  admin = await import('@/lib/billing/orders/admin');
  run = await import('@/lib/billing/run');
  rec = await import('@/lib/billing/orders/reconcile');
  const { linkOAuthAccount } = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob', 'carol']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '', '')", [id, `${id}@test.local`, id]);
    if (id !== 'carol') await linkOAuthAccount({ userId: id, provider: 'profilehub', providerAccountId: `sub-${id}` });
  }
  form = structuredClone(settings.DEFAULT_BILLING_SETTINGS);
  form.enabled = true;
  form.salesOpen = true;
  form.contact = 'help@test.local';
  form.channels.afdian = { userId: 'me', token: TOKEN, noticeKey: '' };
  const [m1, m3] = form.tiers[0].skus;
  m1.channels = { afdian: { planId: 'planM', monthsPerUnit: 1 } };
  m3.channels = { afdian: { planId: 'planQ', monthsPerUnit: 3 } };
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  paid = [];
  requests = [];
  down = false;
  state.user = { id: 'alice', permissions: [] };
  for (const table of ['billing_orders', 'billing_events', 'accesshub_purchases']) await db.execute(`DELETE FROM ${table}`);
  await db.execute("DELETE FROM platform_settings WHERE id LIKE 'billing%'");
  await settings.saveBillingSettings(form);
  key = (await settings.readBillingSettings()).channels.afdian.noticeKey;
  plan.clearPlanCache();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (down) return new Response('', { status: 502 });
    expect(url).toBe('https://afdian.com/api/open/query-order');
    const body = JSON.parse(String(init.body));
    requests.push(body);
    const sign = createHash('md5').update(`${TOKEN}params${body.params}ts${body.ts}user_id${body.user_id}`).digest('hex');
    if (body.sign !== sign) return Response.json({ ec: 400005, em: 'sign' });
    const { out_trade_no: no, page = 1 } = JSON.parse(body.params);
    const list = no ? paid.filter((o) => o.out_trade_no === no) : paid.slice((page - 1) * 3, page * 3);
    return Response.json({ ec: 200, em: '', data: { list, total_page: no ? 1 : Math.ceil(paid.length / 3) } });
  });
});

async function start(sku = 'pro-1m') {
  const { POST } = await import('@/app/api/billing/orders/route');
  const res = await POST(new NextRequest('http://x/', { method: 'POST', body: JSON.stringify({ sku, priceCents: 1 }), headers: { cookie: 'onead_click_id=click-12345' } }));
  const body = await res.json();
  return { status: res.status, order: res.ok ? (await store.getOrder(body.id))! : null! };
}
async function notify(tradeNo: string, { k = key, status = 2 } = {}) {
  const { POST } = await import('@/app/api/billing/notify/[channel]/route');
  const body = JSON.stringify({ ec: 200, data: { type: 'order', order: { out_trade_no: tradeNo, status, total_amount: '9999', address_person: CONSIGNEE } } });
  const res = await POST(new NextRequest(`http://x/api/billing/notify/afdian?key=${k}`, { method: 'POST', body }), { params: Promise.resolve({ channel: 'afdian' }) });
  return { status: res.status, body: await res.json() };
}
const months = async (user = 'alice') => {
  const at = await plan.getPlanExpiresAt(user);
  return at === null ? 0 : Math.round((at - Date.now()) / (30.4 * DAY));
};
const orders = async () => (await admin.listOrders({})).orders;

describe('下单', () => {
  it('价格以服务器为准，付款地址带上订单编号，记下推广来源', async () => {
    const { order } = await start('pro-3m');
    expect(order).toMatchObject({ status: 'pending', amountCents: 7900, months: 3, subject: 'sub-alice', affiliateClickId: 'click-12345' });
    const { getCheckoutUrl } = await import('@/lib/billing/orders/checkout');
    const url = new URL((await getCheckoutUrl(order, false))!);
    expect(url.origin + url.pathname).toBe('https://afdian.com/order/create');
    expect(Object.fromEntries(url.searchParams)).toEqual({ plan_id: 'planQ', product_type: '0', remark: order.reference });
  });

  it('没开放时只有管理员能买；下架、没填方案编号或没关联 OneID 的不能买', async () => {
    expect((await start('pro-12m')).status).toBe(400);
    await settings.saveBillingSettings({ ...form, salesOpen: false });
    expect((await start()).status).toBe(400);
    state.user.permissions = ['system:platform_settings'];
    expect((await start()).status).toBe(200);
    await settings.saveBillingSettings(form);
    state.user = { id: 'carol', permissions: [] };
    expect((await start()).status).toBe(400);
  });

  it('别人不能读我的订单', async () => {
    const { order } = await start();
    const { GET } = await import('@/app/api/billing/orders/[id]/route');
    const read = async () => (await GET(new NextRequest('http://x/'), { params: Promise.resolve({ id: order.id }) })).status;
    expect(await read()).toBe(200);
    state.user = { id: 'bob', permissions: [] };
    expect(await read()).toBe(404);
  });
});

describe('到账', () => {
  it('通知后开通，重复和同时到达只算一次，以查询到的金额为准', async () => {
    const { order } = await start();
    const no = pay({ remark: order.reference });
    const results = await Promise.all([notify(no), notify(no), notify(no)]);
    expect(results.map((r) => r.body)).toEqual(Array(3).fill({ ec: 200, em: '' }));
    await notify(no);
    expect(await store.getOrder(order.id)).toMatchObject({ status: 'paid', paidCents: 2900, tradeNo: no });
    expect(await orders()).toHaveLength(1);
    expect(await months()).toBe(1);
  });

  it('密钥不对时拒绝，不去查询', async () => {
    const { order } = await start();
    const no = pay({ remark: order.reference });
    expect((await notify(no, { k: 'x' })).status).toBe(401);
    expect((await notify(no, { k: '' })).status).toBe(401);
    expect(requests).toHaveLength(0);
  });

  it('伪造的、没付款的和别的商品的通知不产生订单', async () => {
    expect((await notify('202600000000')).status).toBe(200);
    expect((await notify(pay({ status: 1 }))).status).toBe(200);
    expect((await notify(pay({ plan: 'other' }))).status).toBe(200);
    expect(await orders()).toHaveLength(0);
  });

  it('查询失败时让对方重试', async () => {
    const { order } = await start();
    const no = pay({ remark: order.reference });
    down = true;
    expect((await notify(no)).status).toBe(503);
    down = false;
    expect((await notify(no)).status).toBe(200);
    expect(await months()).toBe(1);
  });

  it('同一个付款页付两次，两次都算', async () => {
    const { order } = await start();
    await notify(pay({ remark: order.reference }));
    await notify(pay({ remark: order.reference }));
    expect((await orders()).map((o) => [o.status, o.userId])).toEqual([['paid', 'alice'], ['paid', 'alice']]);
    expect(await months()).toBe(2);
  });

  it('关闭后才到账仍然有效', async () => {
    const { order } = await start();
    await store.closeStaleOrders(Date.now() + 1);
    expect((await store.getOrder(order.id))?.status).toBe('closed');
    await notify(pay({ remark: order.reference }));
    expect(await months()).toBe(1);
  });

  it('付的是另一个时长，按实际付的开通', async () => {
    const { order } = await start();
    await notify(pay({ remark: `你好 ${order.reference.toLowerCase()}！`, plan: 'planQ', amount: '79.00' }));
    expect(await store.getOrder(order.id)).toMatchObject({ status: 'paid', months: 3, skuCode: 'pro-3m', amountCents: 7900 });
    expect(await months()).toBe(3);
  });

  it('一次买几份，没有这么长的规格时按单份价格算', async () => {
    const { order } = await start();
    await notify(pay({ remark: order.reference, month: 2, amount: '58.00' }));
    expect(await months()).toBe(2);
  });

  it('下单后涨价，按下单时的价格核对', async () => {
    const { order } = await start();
    const raised = await settings.readBillingSettings();
    raised.tiers[0].skus[0].priceCents = 3900;
    await settings.saveBillingSettings(raised);
    expect((await notify(pay({ remark: order.reference }))).status).toBe(200);
    expect(await store.getOrder(order.id)).toMatchObject({ status: 'paid', amountCents: 2900 });
    expect(await months()).toBe(1);
  });

  it('金额不够或留言被改时等管理员处理，只能处理一次', async () => {
    const { order } = await start();
    await notify(pay({ remark: order.reference, amount: '1.00' }));
    expect((await store.getOrder(order.id))?.status).toBe('review');
    await notify(pay({ remark: '加油' }));
    expect(await months()).toBe(0);

    const unknown = (await orders()).find((o) => o.subject === null)!;
    await admin.resolveReview(unknown.id, { email: 'bob@test.local', months: 1, reason: '本人联系' }, 'admin');
    expect(await months('bob')).toBe(1);
    await expect(admin.resolveReview(unknown.id, { email: '', months: 1, reason: 'x' }, 'admin')).rejects.toMatchObject({ code: 'notReview' });
    await admin.resolveReview(order.id, { email: '', months: 1, reason: '金额不够' }, 'admin');
    expect((await store.listOwnOrders('alice', ['sub-alice'])).map(store.buyerStatus)).toEqual(['ignored']);
    await notify(paid[1].out_trade_no as string);
    expect(await months()).toBe(0);
  });

  it('不开通以后可以重新处理', async () => {
    const { order } = await start();
    await notify(pay({ remark: order.reference, amount: '1.00' }));
    await admin.resolveReview(order.id, { email: '', months: 1, reason: '点错了' }, 'admin');
    expect(await months()).toBe(0);
    await db.execute('UPDATE billing_orders SET paid_at = ?', [Date.now() - 60 * DAY]);
    await admin.resolveReview(order.id, { email: 'alice@test.local', months: 1, reason: '补上' }, 'admin');
    expect(await months()).toBe(1);
  });

  it('带着订单编号、但方案编号已经换掉或内容读不懂的付款，等管理员处理', async () => {
    for (const over of [{ plan: 'other' }, { month: 0 }]) {
      const { order } = await start();
      await notify(pay({ remark: order.reference, ...over }));
      expect(await store.getOrder(order.id)).toMatchObject({ status: 'review', months: 1, amountCents: 2900, paidCents: 2900 });
    }
  });

  it('没有对应价格的付款，第二次付同样的钱也不会自动开通', async () => {
    const next = await settings.readBillingSettings();
    next.tiers[0].skus[1].channels = { afdian: { planId: 'planQ', monthsPerUnit: 1 } };
    await settings.saveBillingSettings(next);
    const { order } = await start('pro-3m');
    for (let i = 0; i < 2; i++) await notify(pay({ remark: order.reference, plan: 'planQ', month: 1, amount: '5.00' }));
    expect((await orders()).map((o) => [o.status, o.amountCents, o.months])).toEqual([['review', 7900, 3], ['review', 7900, 3]]);
    expect(await months()).toBe(0);
  });

  it('停止销售后，旧的订单页不能再去付款', async () => {
    const { order } = await start();
    const { getCheckoutUrl } = await import('@/lib/billing/orders/checkout');
    await settings.saveBillingSettings({ ...form, salesOpen: false });
    expect(await getCheckoutUrl(order, false)).toBeNull();
    expect(await getCheckoutUrl(order, true)).not.toBeNull();
  });

  it('日志和数据库里没有收货人的信息', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { order } = await start();
    const no = pay({ remark: order.reference });
    down = true;
    await notify(no);
    down = false;
    await notify(no);
    const text = JSON.stringify([error.mock.calls.map((c) => c.map(String)), await db.query('SELECT * FROM billing_orders'), await db.query('SELECT * FROM billing_events')]);
    expect(text).not.toContain(CONSIGNEE);
    error.mockRestore();
  });
});

describe('定时核对', () => {
  const reconcile = () => settings.readBillingSettings().then((s) => rec.reconcile('afdian', s));

  it('补上漏掉的通知，隔几分钟才核对一次', async () => {
    const { order } = await start();
    pay({ remark: order.reference });
    await run.runBilling();
    expect(await months()).toBe(1);
    const count = requests.length;
    await run.runBilling();
    expect(requests).toHaveLength(count);
  });

  it('第一次核对不把以前的赞助当成订单，之后的才算', async () => {
    pay();
    pay();
    expect(await reconcile()).toBe(0);
    pay({ remark: '忘了带编号' });
    expect(await reconcile()).toBe(1);
    expect(await reconcile()).toBe(0);
    expect((await orders()).map((o) => o.status)).toEqual(['review']);
  });

  it('漏掉的在后面几页也能补上，上次的位置那笔被撤走也不影响', async () => {
    pay();
    pay();
    await reconcile();
    paid.shift();
    const { order } = await start();
    pay({ remark: order.reference });
    for (let i = 0; i < 7; i++) pay({ plan: 'other' });
    expect(await reconcile()).toBe(1);
    expect(await orders()).toHaveLength(1);
    expect(await months()).toBe(1);
  });

  it('积压太多时分几次读完，不漏', async () => {
    pay();
    await reconcile();
    const { order } = await start();
    pay({ remark: order.reference });
    for (let i = 0; i < 70; i++) pay({ plan: 'other' });
    expect(await reconcile()).toBe(0);
    pay({ plan: 'other' });
    expect(await reconcile()).toBe(1);
    expect(await months()).toBe(1);
    const after = await rec.getChannelSync('afdian');
    expect(after?.resume).toBeUndefined();
    const count = requests.length;
    await reconcile();
    expect(requests.length - count).toBe(3);
  });

  it('先看到没付款的订单，付款后也能补上', async () => {
    const { order } = await start();
    pay({ remark: order.reference, status: 1 });
    for (let i = 0; i < 4; i++) pay({ plan: 'other' });
    await reconcile();
    paid.find((o) => o.remark)!.status = 2;
    expect(await reconcile()).toBe(1);
  });

  it('换账号后，新账号以前的赞助不算订单', async () => {
    pay();
    await reconcile();
    const old = await settings.readBillingSettings();
    await settings.saveBillingSettings({ ...old, channels: { afdian: { ...old.channels.afdian, userId: 'other' } } });
    // 换账号时，旧账号的核对刚好还在跑
    await rec.reconcile('afdian', old);
    paid = [];
    pay();
    pay();
    expect(await reconcile()).toBe(0);
    pay();
    expect(await reconcile()).toBe(1);
  });

  it('读取失败时不移动位置', async () => {
    pay();
    await reconcile();
    const before = (await rec.getChannelSync('afdian'))?.cursor;
    pay();
    down = true;
    await expect(reconcile()).rejects.toThrow();
    expect(await rec.getChannelSync('afdian')).toMatchObject({ cursor: before, ok: false });
    down = false;
    expect(await reconcile()).toBe(1);
  });
});

describe('渠道设置', () => {
  it('令牌加密保存，接口不返回，留空保留原来的，重新加密后仍能读', async () => {
    state.user.permissions = ['system:platform_settings'];
    const route = await import('@/app/api/admin/billing/route');
    const put = async (body: object) => route.PUT(new NextRequest('http://x/', { method: 'PUT', body: JSON.stringify(body) }));
    const res = await put({ ...form, channels: { afdian: { userId: 'me' } } });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain(TOKEN);
    expect((await settings.readBillingSettings()).channels.afdian).toEqual({ userId: 'me', token: TOKEN, noticeKey: key });
    expect((await put({ ...form, channels: { afdian: { userId: 'other' } } })).status).toBe(400);

    expect((await put({ ...form, channels: { afdian: { userId: 'other', token: TOKEN } } })).status).toBe(200);

    const { encryptStoredCredentials } = await import('@/lib/persistence/encrypt-credentials');
    expect((await encryptStoredCredentials()).failed).toEqual([]);
    const row = await db.queryOne<{ settings_json: string }>("SELECT settings_json FROM platform_settings WHERE id = 'billing'");
    expect(row?.settings_json).not.toContain(TOKEN);
    expect(row?.settings_json).not.toContain(key);
    expect((await settings.readBillingSettings()).channels.afdian.token).toBe(TOKEN);
  });
});
