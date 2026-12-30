import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-billing-'));
const state = vi.hoisted(() => ({ user: { id: 'admin', permissions: ['system:platform_settings'] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

const ISSUER = 'https://profilehub.test';
const DAY = 86_400_000;
const PAID = { maxBotsPerUser: 9, maxFlowsPerUser: 9, maxTriggersPerUser: 9, maxJobsPerUser: 9, maxScheduledTasksPerUser: 9, callApiPerMinutePerUser: 9, aiRequestsPerMinutePerUser: 9, botActionsPerMinutePerUser: 9 };

let db: typeof import('@/lib/data-layer').db;
let plan: typeof import('@/lib/billing/plan');
let settings: typeof import('@/lib/billing/billing-settings');
let grants: typeof import('@/lib/billing/grants');
let store: typeof import('@/lib/billing/orders/store');
let orders: typeof import('@/lib/billing/orders/admin');
let run: typeof import('@/lib/billing/run');
let admin: typeof import('@/app/api/admin/billing/route');
let form: import('@/lib/billing/billing-settings').BillingSettings;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  plan = await import('@/lib/billing/plan');
  settings = await import('@/lib/billing/billing-settings');
  grants = await import('@/lib/billing/grants');
  store = await import('@/lib/billing/orders/store');
  orders = await import('@/lib/billing/orders/admin');
  run = await import('@/lib/billing/run');
  admin = await import('@/app/api/admin/billing/route');
  form = structuredClone(settings.DEFAULT_BILLING_SETTINGS);
  form.enabled = true;
  form.tiers[0].limits = PAID;
  const { linkOAuthAccount } = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute(
      'INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']
    );
    await linkOAuthAccount({ userId: id, provider: 'profilehub', providerAccountId: `sub-${id}` });
  }
  const { saveAuthSettings, DEFAULT_AUTH_SETTINGS } = await import('@/lib/auth/auth-settings');
  const auth = structuredClone(DEFAULT_AUTH_SETTINGS);
  auth.providers.profilehub.baseUrl = ISSUER;
  await saveAuthSettings(auth);
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  vi.unstubAllGlobals();
  const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
  // 免费版每项 1，付费版每项 9
  await savePlatformSettings({
    ...DEFAULT_PLATFORM_SETTINGS,
    ...(Object.fromEntries(Object.keys(PAID).map((k) => [k, 1])) as typeof PAID),
  });
  state.user = { id: 'admin', permissions: ['system:platform_settings'] };
  await db.execute('DELETE FROM accesshub_purchases');
  for (const table of ['billing_orders', 'billing_events']) await db.execute(`DELETE FROM ${table}`);
  await db.execute("DELETE FROM platform_settings WHERE id = 'accesshub'");
  await settings.saveBillingSettings(form);
  plan.clearPlanCache();
});

type Over = { grant?: string; product?: string; sub?: string; months?: number; at?: number };
const buy = (over: Over = {}) => ({
  grantId: over.grant ?? 'g1',
  subject: over.sub ?? 'sub-alice',
  product: over.product ?? 'pro',
  months: over.months ?? 1,
  completedAt: over.at ?? Date.now(),
});
const push = (over?: Over) => grants.writeGrant(buy(over));
const revoke = (over?: Over) => grants.writeGrant(buy(over), Date.now());

describe('到期时间', () => {
  const at = (s: string) => Date.parse(`${s}T08:00:00Z`);
  it.each([
    ['没有购买', [], null],
    ['一个月', [['2026-01-10', 1]], '2026-02-10'],
    ['月末', [['2026-01-31', 1]], '2026-02-28'],
    ['提前续费接在后面，不逐次变短', [['2026-01-31', 1], ['2026-02-10', 1]], '2026-03-31'],
    ['过期后重新算起', [['2026-01-10', 1], ['2026-05-01', 2]], '2026-07-01'],
    ['顺序不影响结果', [['2026-05-01', 2], ['2026-01-10', 1]], '2026-07-01'],
    ['跨年', [['2026-12-15', 12]], '2027-12-15'],
  ] as [string, [string, number][], string | null][])('%s', (_name, list, expected) => {
    const result = plan.planExpiresAt(list.map(([d, months]) => ({ completedAt: at(d), months })));
    expect(result).toBe(expected && at(expected));
  });
});

describe('权益', () => {
  it('开通后上限提高，只影响买家', async () => {
    expect(await plan.getPaidLimits('alice')).toBeNull();
    await push();
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
    expect(await plan.getPaidLimits('bob')).toBeNull();
  });

  it('重复写入只算一次', async () => {
    await push();
    const first = await plan.getPlanExpiresAt('alice');
    await push({ at: Date.now() + DAY });
    expect(await plan.getPlanExpiresAt('alice')).toBe(first);
  });

  it('撤销后失效，再次写入也不恢复；另一份仍有效', async () => {
    await push();
    await revoke();
    await push();
    expect(await plan.getPaidLimits('alice')).toBeNull();
    await push({ grant: 'g2', months: 2 });
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
  });

  it.each([
    ['已过期', { at: Date.now() - 40 * DAY }],
    ['其他套餐', { product: 'Pro' }],
  ])('%s 不提高上限', async (_name, over) => {
    await push(over);
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });

  it('OneID 换了地址以后，权益仍然有效', async () => {
    const { getAuthSettings, saveAuthSettings } = await import('@/lib/auth/auth-settings');
    const auth = await getAuthSettings();
    await push();
    const moved = structuredClone(auth);
    moved.providers.profilehub.baseUrl = 'https://moved.test';
    await saveAuthSettings(moved);
    plan.clearPlanCache();
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
    await saveAuthSettings(auth);
  });

  it('以前由 AccessHub 写入的购买仍然有效，别的地址的不算', async () => {
    const insert = (id: string, issuer: string, sub: string) =>
      db.execute('INSERT INTO accesshub_purchases (grant_id, issuer, subject, product, months, completed_at) VALUES (?, ?, ?, ?, 1, ?)', [id, issuer, sub, 'pro', Date.now()]);
    await insert('old', ISSUER, 'sub-alice');
    await insert('other', 'https://other.test', 'sub-bob');
    plan.clearPlanCache();
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
    expect(await plan.getPaidLimits('bob')).toBeNull();
  });

  it('先购买、后关联账号也能生效', async () => {
    const { linkOAuthAccount, unlinkOAuthAccount } = await import('@/lib/persistence/data');
    await push({ sub: 'sub-late' });
    const link = await linkOAuthAccount({ userId: 'bob', provider: 'profilehub', providerAccountId: 'sub-late' });
    expect(await plan.getPaidLimits('bob')).toEqual(PAID);
    await unlinkOAuthAccount(link.id, 'bob');
  });

  it('停用后用户回到免费版', async () => {
    await push();
    await settings.saveBillingSettings({ ...form, enabled: false });
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });
});

describe('付费版上限生效的位置', () => {
  it('不会低于免费版', async () => {
    const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxBotsPerUser: 0, maxFlowsPerUser: 50, maxJobsPerUser: 1 });
    await push();
    expect(await plan.getPaidLimits('alice')).toMatchObject({ maxBotsPerUser: 0, maxFlowsPerUser: 50, maxJobsPerUser: 9 });
  });

  it('创建数量', async () => {
    const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxJobsPerUser: 1 });
    const { createWithinLimit } = await import('@/lib/security/resource-limits');
    const data = await import('@/lib/persistence/data');
    const add = (id: string) =>
      createWithinLimit({
        user: { id: 'alice' },
        resource: 'jobs',
        save: () => data.saveJob({ id, name: id, enabled: true, steps: [], ownerId: 'alice', createdAt: 0, updatedAt: 0 }),
        undo: () => data.deleteJob(id, 'alice'),
      });
    expect(await add('j1')).toBeNull();
    expect((await add('j2'))?.status).toBe(403);
    await push();
    expect(await add('j2')).toBeNull();
    await revoke();
    expect((await add('j3'))?.status).toBe(403);
    expect(await data.countOwned('jobs', 'alice')).toBe(2);
  });

  it('流程的请求频率按机器人归属的用户计算', async () => {
    const { takeFlowRequest } = await import('@/core/flow/flow-rate');
    const context = (ownerId: string) =>
      ({ bot: { ownerId }, flow: {}, platform: { perMinute: { api: 2, ai: 2, bot: 2 } } }) as never;
    const uses = async (owner: string) => {
      let n = 0;
      try {
        while (n < 20) {
          await takeFlowRequest('api', context(owner));
          n++;
        }
      } catch {
        // 次数用完
      }
      return n;
    };
    await push();
    expect(await uses('bob')).toBe(2);
    expect(await uses('alice')).toBe(9);
  });
});

/** 已付款的订单，还没有写权益 */
async function paidOrder(over: Partial<import('@/lib/billing/orders/store').Order> = {}) {
  const now = Date.now();
  const order = {
    id: 'o1', reference: store.newReference(), userId: 'alice', subject: 'sub-alice', planCode: 'pro', skuCode: 'pro-3m', months: 3,
    amountCents: 7900, paidCents: 7900, currency: 'CNY', channel: 'test', tradeNo: 't1', status: 'paid' as const, createdAt: now, paidAt: now,
    refundedAt: null, refundedCents: null, affiliateClickId: null, note: null, ...over,
  };
  expect(await store.insertOrder(order)).toBe(true);
  return order;
}
const count = async (sql: string) => Number((await db.queryOne<{ c: number }>(sql))?.c);
const monthsLeft = async (user: string) => Math.round((((await plan.getPlanExpiresAt(user)) ?? Date.now()) - Date.now()) / (30.4 * DAY));

describe('订单', () => {
  it('付款后、写权益前中断，定时任务补上，只补一次', async () => {
    await paidOrder();
    expect(await plan.getPaidLimits('alice')).toBeNull();
    await run.runBilling();
    await run.runBilling();
    expect(await monthsLeft('alice')).toBe(3);
    expect(await count("SELECT COUNT(*) AS c FROM billing_events WHERE type = 'purchase.completed'")).toBe(1);
  });

  it('还不知道买家的订单不写权益', async () => {
    await paidOrder({ subject: null, userId: null });
    await run.runBilling();
    expect(await count('SELECT COUNT(*) AS c FROM accesshub_purchases')).toBe(0);
  });

  it('同一个渠道订单号只能有一张订单', async () => {
    const order = await paidOrder();
    expect(await store.insertOrder({ ...order, id: 'o2' })).toBe(false);
  });

  it('全额退款后收回，部分退款保留一部分月数', async () => {
    await paidOrder();
    await paidOrder({ id: 'o2', tradeNo: 't2', userId: 'bob', subject: 'sub-bob' });
    await run.runBilling();
    expect(await orders.markRefunded('o1', { cents: 7900, keepMonths: 0, reason: '不想用了' }, 'admin')).toMatchObject({ status: 'refunded', refundedCents: 7900 });
    expect(await plan.getPlanExpiresAt('alice')).toBeNull();
    await orders.markRefunded('o2', { cents: 5000, keepMonths: 1, reason: '只用一个月' }, 'admin');
    expect(Object.fromEntries((await orders.listOrders({})).orders.map((o) => [o.id, o.keptMonths]))).toEqual({ o1: null, o2: 1 });
    expect(await monthsLeft('bob')).toBe(1);
    await run.runBilling();
    expect(await monthsLeft('bob')).toBe(1);
    await expect(orders.markRefunded('o1', { cents: 7900, keepMonths: 0, reason: 'x' }, 'admin')).rejects.toMatchObject({ code: 'notPaid' });
  });

  it('退款登记到一半中断，定时任务接着做完；权益还没写上时也不会补回来', async () => {
    await paidOrder();
    await store.appendEvent({ id: 'order.refund:o1', orderId: 'o1', type: 'order.refund', actor: 'admin', payload: { cents: 7900, keepMonths: 0, reason: 'x' } });
    // 另一位管理员填了不同的内容，以先登记的为准
    await expect(orders.markRefunded('o1', { cents: 100, keepMonths: 2, reason: 'y' }, 'bob')).rejects.toMatchObject({ code: 'otherRefund' });
    await db.execute("UPDATE billing_orders SET status = 'paid', refunded_at = NULL WHERE id = 'o1'");
    await run.runBilling();
    expect((await store.getOrder('o1'))?.status).toBe('refunded');
    expect(await plan.getPlanExpiresAt('alice')).toBeNull();
  });

  it('退款金额和保留月数不能超过订单', async () => {
    await paidOrder();
    await expect(orders.markRefunded('o1', { cents: 7901, keepMonths: 0, reason: 'x' }, 'admin')).rejects.toMatchObject({ code: 'badAmount' });
    await expect(orders.markRefunded('o1', { cents: 1, keepMonths: 3, reason: 'x' }, 'admin')).rejects.toMatchObject({ code: 'badMonths' });
  });

  it('赠送立即生效，重复提交只送一次，可以收回', async () => {
    const gift = { email: 'Alice@test.local', planCode: 'pro', months: 2, reason: '内测', requestId: 'r'.repeat(16) };
    const order = await orders.giftPlan(gift, 'admin');
    expect((await orders.giftPlan(gift, 'admin')).id).toBe(order.id);
    expect(await monthsLeft('alice')).toBe(2);
    await expect(orders.giftPlan({ ...gift, email: 'bob@test.local' }, 'admin')).rejects.toMatchObject({ code: 'giftChanged' });
    await orders.markRefunded(order.id, { cents: 0, keepMonths: 0, reason: 'x' }, 'admin');
    await orders.giftPlan(gift, 'admin');
    expect(await plan.getPlanExpiresAt('alice')).toBeNull();
    await expect(orders.giftPlan({ ...gift, email: 'none@test.local' }, 'admin')).rejects.toMatchObject({ code: 'userNotFound' });
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('carol', 'carol@test.local', 'c', 1, '', '')");
    await expect(orders.giftPlan({ ...gift, email: 'carol@test.local' }, 'admin')).rejects.toMatchObject({ code: 'notLinked' });
  });

  it('按状态和关键字查找，搜索里的通配符按原样处理', async () => {
    await paidOrder();
    await paidOrder({ id: 'o2', tradeNo: 't2', userId: 'bob', subject: 'sub-bob', status: 'review' });
    const ids = async (query: Parameters<typeof orders.listOrders>[0]) => (await orders.listOrders(query)).orders.map((o) => o.id);
    expect(await ids({ q: 'alice@' })).toEqual(['o1']);
    expect(await ids({ q: 't2' })).toEqual(['o2']);
    expect(await ids({ status: 'review' })).toEqual(['o2']);
    expect(await ids({ q: '%' })).toEqual([]);
  });

  it('删除账号后保留订单，重新注册后权益仍在', async () => {
    const data = await import('@/lib/persistence/data');
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('dave', 'dave@test.local', 'd', 1, '', '')");
    await paidOrder({ userId: 'dave', subject: 'sub-dave' });
    await run.runBilling();
    await data.deleteUser('dave');
    expect(await store.getOrder('o1')).toMatchObject({ userId: null, subject: 'sub-dave' });
    const link = await data.linkOAuthAccount({ userId: 'bob', provider: 'profilehub', providerAccountId: 'sub-dave' });
    plan.clearPlanCache();
    expect(await plan.getPaidLimits('bob')).toEqual(PAID);
    await data.unlinkOAuthAccount(link.id, 'bob');
  });
});

describe('设置', () => {
  const put = async (body: unknown) => {
    const res = await admin.PUT(new NextRequest('http://test.local/', { method: 'PUT', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const without = (code: string) => {
    const next = structuredClone(form);
    next.tiers[0].skus = next.tiers[0].skus.filter((s) => s.code !== code);
    return next;
  };

  it('保存后读到同样的内容，填错时拒绝', async () => {
    expect((await put(form)).body.settings).toEqual({ ...form, channels: { afdian: { userId: '' } } });
    const bad = structuredClone(form) as any;
    bad.tiers[0].limits.maxBotsPerUser = null;
    expect((await put(bad)).status).toBe(400);
    const same = structuredClone(form);
    same.tiers[0].skus[1].code = same.tiers[0].skus[0].code;
    expect((await put(same)).status).toBe(400);
  });

  it('卖出过的规格和档位不能删，没卖过的可以', async () => {
    await paidOrder();
    expect((await put(without('pro-3m'))).status).toBe(409);
    expect((await put(without('pro-1m'))).status).toBe(200);
    const renamed = structuredClone(form);
    renamed.tiers[0].code = 'max';
    expect((await put(renamed)).status).toBe(409);
  });

  it('第一次读取时沿用旧设置的上限和 AI 额度，不带令牌，旧设置保持不变', async () => {
    const old = JSON.stringify({ enabled: true, baseUrl: 'https://hub.test', token: 'ahp_x', signingSecret: 'ahs_x', product: 'Old', limits: PAID, freeMonthlyTokens: 5, freeAllowManagedModels: true, paidMonthlyTokens: 70, paidMonthlyCreditUsdMicros: 0 });
    await db.execute("DELETE FROM platform_settings WHERE id = 'billing'");
    await db.execute("INSERT INTO platform_settings (id, settings_json, updated_at) VALUES ('accesshub', ?, '')", [old]);
    const value = await settings.readBillingSettings();
    expect(value).toMatchObject({ enabled: true, free: { monthlyTokens: 5, allowManagedModels: true }, tiers: [{ code: 'Old', limits: PAID, monthlyTokens: 70, monthlyCreditUsdMicros: 0 }] });
    expect(JSON.stringify(value)).not.toMatch(/ahp_|ahs_|hub\.test/);
    await settings.saveBillingSettings(value);
    expect((await db.queryOne<{ settings_json: string }>("SELECT settings_json FROM platform_settings WHERE id = 'accesshub'"))?.settings_json).toBe(old);
  });

  it('旧设置有重复的商品标识或档数太多时也能读取，单档放在最前面', async () => {
    const tier = (i: number, product: string, monthlyTokens = 0) => ({ code: `t${i}`, name: `T${i}`, product, monthlyTokens, limits: PAID });
    const tiers = [tier(0, 'same', 1), tier(1, 'same', 5), ...Array.from({ length: 8 }, (_, i) => tier(i + 2, `p${i}`))];
    await db.execute("DELETE FROM platform_settings WHERE id = 'billing'");
    await db.execute("INSERT INTO platform_settings (id, settings_json, updated_at) VALUES ('accesshub', ?, '')", [JSON.stringify({ enabled: true, product: 'Old', limits: PAID, tiers })]);
    const value = await settings.readBillingSettings();
    expect(value.tiers).toHaveLength(10);
    expect(value.tiers.slice(0, 2)).toMatchObject([{ code: 'Old' }, { code: 'same', monthlyTokens: 5 }]);
  });

  it('没有平台设置权限时拒绝', async () => {
    const list = await import('@/app/api/admin/billing/orders/route');
    const refund = await import('@/app/api/admin/billing/orders/[id]/refund/route');
    await paidOrder();
    state.user = { id: 'alice', permissions: [] };
    const req = (method: string) => new NextRequest('http://test.local/', { method, ...(method === 'GET' ? {} : { body: '{}' }) });
    expect((await admin.GET()).status).toBe(403);
    expect((await put(form)).status).toBe(403);
    expect((await list.GET(req('GET'))).status).toBe(403);
    expect((await list.POST(req('POST'))).status).toBe(403);
    expect((await refund.POST(req('POST'), { params: Promise.resolve({ id: 'o1' }) })).status).toBe(403);
  });
});
