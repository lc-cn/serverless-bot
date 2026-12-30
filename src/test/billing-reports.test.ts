import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-reports-'));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'admin', permissions: ['system:platform_settings'] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

const CLICK = 'click-12345678';
let db: typeof import('@/lib/data-layer').db;
let settings: typeof import('@/lib/billing/billing-settings');
let admin: typeof import('@/lib/billing/orders/admin');
let reports: typeof import('@/lib/billing/reports');

type Sent = { url: string; body: Record<string, any>; headers: Record<string, string> };
let sent: Sent[] = [];
let oneAd: () => Response;
let reverse: () => Response;
let oneTrack: () => Response;
const to = (host: string) => sent.filter((s) => s.url.includes(host)).map((s) => s.body);
const purchases = () => sent.filter((s) => s.url === 'https://ad.l2cl.link/api/postback').map((s) => s.body);
const reverses = () => sent.filter((s) => s.url === 'https://ad.l2cl.link/api/postback/reverse').map((s) => s.body);
const events = () => to('track').map((b) => b.events[0]);
const rows = () => db.query<{ id: string; status: string; result: string; attempts: number }>('SELECT id, status, result, attempts FROM billing_deliveries ORDER BY id');

/** 已付款的订单 */
async function paid(id: string, { subject = 'sub-alice', click = CLICK as string | null, at = Date.now(), channel = 'afdian', cents = 2900 } = {}) {
  await db.execute(
    `INSERT INTO billing_orders (id, reference, user_id, subject, sku_code, plan_code, months, amount_cents, currency, channel, trade_no, status, paid_cents, paid_at, affiliate_click_id, created_at)
     VALUES (?, ?, 'alice', ?, 'pro-1m', 'pro', 1, ?, 'CNY', ?, ?, 'paid', ?, ?, ?, ?)`,
    [id, `r-${id}`, subject, cents, channel, `t-${id}`, cents, at, click, at],
  );
}
const refund = (id: string, cents: number) => db.execute("UPDATE billing_orders SET status = 'refunded', refunded_cents = ?, refunded_at = ? WHERE id = ?", [cents, Date.now(), id]);
/** 到了下次发送的时间 */
const due = () => db.execute("UPDATE billing_deliveries SET next_attempt_at = 0");
async function turnOn(on: { onead?: number; onetrack?: number }) {
  await settings.saveBillingSettings({ ...structuredClone(settings.DEFAULT_BILLING_SETTINGS), enabled: true, reports: { onead: on.onead ?? null, onetrack: on.onetrack ?? null } });
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  settings = await import('@/lib/billing/billing-settings');
  admin = await import('@/lib/billing/orders/admin');
  reports = await import('@/lib/billing/reports');
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'alice@test.local', 'alice', 1, '', '')");
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  vi.stubEnv('ONEAD_POSTBACK_SECRET', 'ad-secret');
  vi.stubEnv('ONETRACK_WRITE_KEY', 'track-key');
  sent = [];
  oneAd = () => Response.json({ rewarded: false, status: 'pending' });
  reverse = () => Response.json({ status: 'reversed' });
  oneTrack = () => Response.json({ accepted: 1 });
  for (const table of ['billing_orders', 'billing_deliveries', 'billing_events']) await db.execute(`DELETE FROM ${table}`);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return String(url).endsWith('/reverse') ? reverse() : String(url).includes('ad.l2cl.link') ? oneAd() : oneTrack();
  });
});

describe('上报付款', () => {
  it('默认关闭，没有密钥时也不发', async () => {
    await paid('a');
    await turnOn({});
    await reports.sendReports();
    vi.stubEnv('ONEAD_POSTBACK_SECRET', '');
    vi.stubEnv('ONETRACK_WRITE_KEY', '');
    await turnOn({ onead: 1, onetrack: 1 });
    await reports.sendReports();
    expect([sent.length, (await rows()).length]).toEqual([0, 0]);
  });

  it('OneAd 只报每个人的第一次付款，不带邮箱，续费和赠送不报', async () => {
    await turnOn({ onead: 1 });
    await paid('gift', { channel: 'manual', at: 10, cents: 0 });
    await paid('a', { at: 1_700_000_000_123 });
    await reports.sendReports();
    await paid('b', { at: 1_700_000_999_000 });
    await reports.sendReports();
    expect(purchases()).toEqual([{ click_id: CLICK, event: 'purchase', user_id: 'sub-alice', amount: 2900, currency: 'CNY', order_id: 'a', occurred_at: 1_700_000_000 }]);
    expect(sent[0].headers['X-OneAd-Postback-Secret']).toBe('ad-secret');
    expect(await rows()).toMatchObject([{ id: 'onead:purchase:sub-alice', status: 'done', result: 'pending' }]);
  });

  it('第一次付款没有推荐人，或者在打开之前，之后的付款也不报', async () => {
    await turnOn({ onead: 150 });
    await paid('a', { at: 200, click: null });
    await paid('b', { at: 300 });
    await paid('c', { at: 100, subject: 'sub-bob' });
    await paid('d', { at: 300, subject: 'sub-bob' });
    await reports.sendReports();
    expect(purchases()).toEqual([]);
  });

  it.each(['rule_disabled_or_zero', 'site_disabled', 'campaign_disabled'])('OneAd 没设置好（%s）时留给管理员，之后能重新发送', async (reason) => {
    await turnOn({ onead: 1 });
    await paid('a');
    oneAd = () => Response.json({ rewarded: false, status: 'unrewarded', reason });
    await reports.sendReports();
    await due();
    await reports.sendReports();
    expect(purchases()).toHaveLength(1);
    const [failed] = await reports.listFailedReports();
    expect(failed).toMatchObject({ orderId: 'a', result: reason });

    oneAd = () => Response.json({ rewarded: false, status: 'pending' });
    const { POST } = await import('@/app/api/admin/billing/deliveries/route');
    const res = await POST(new NextRequest('http://x/', { method: 'POST', body: JSON.stringify({ id: failed.id, action: 'retry' }) }));
    expect(await res.json()).toEqual({ failed: [] });
    await reports.sendReports();
    expect(purchases()).toHaveLength(2);
    expect(await rows()).toMatchObject([{ status: 'done', result: 'pending' }]);
  });

  it('OneAd 出错时过会儿再发，被拒绝时不重发', async () => {
    await turnOn({ onead: 1 });
    await paid('a');
    oneAd = () => new Response('', { status: 502 });
    await reports.sendReports();
    await reports.sendReports();
    expect(purchases()).toHaveLength(1);
    await due();
    oneAd = () => new Response('', { status: 401 });
    await reports.sendReports();
    await due();
    await reports.sendReports();
    expect(purchases()).toHaveLength(2);
    expect(await rows()).toMatchObject([{ status: 'attention', result: 'HTTP 401', attempts: 2 }]);
  });

  it('从没发过就全额退款的，不报购买也不报撤销', async () => {
    await turnOn({ onetrack: 1 });
    await paid('a');
    await reports.sendReports();
    await turnOn({ onead: 1 });
    // 登记以后、发送以前退款
    await db.execute("INSERT INTO billing_deliveries (id, order_id, target, payload, status, attempts, next_attempt_at, created_at) VALUES ('onead:purchase:sub-alice', 'a', 'onead', '{}', 'pending', 0, 0, 0)");
    await refund('a', 2900);
    await reports.sendReports();
    await reports.sendReports();
    expect([purchases().length, reverses().length]).toEqual([0, 0]);
    expect((await rows()).find((r) => r.id.startsWith('onead'))).toMatchObject({ status: 'done', result: 'cancelled' });
  });

  it('发过但不知道结果的，先问出结果再撤销，重发的内容不变', async () => {
    await turnOn({ onead: 1 });
    await paid('a');
    oneAd = () => {
      throw new Error('timeout');
    };
    await reports.sendReports();
    await refund('a', 2900);
    await due();
    await reports.sendReports();
    expect([purchases().length, reverses().length]).toEqual([2, 0]);
    await due();
    oneAd = () => Response.json({ rewarded: false, status: 'pending', duplicate: true });
    await reports.sendReports();
    await reports.sendReports();
    await reports.sendReports();
    expect(purchases()).toHaveLength(3);
    expect(new Set(purchases().map((x) => JSON.stringify(x))).size).toBe(1);
    expect(reverses()).toEqual([{ event: 'purchase', order_id: 'a', refund_id: 'a:refund', refund_amount: 2900, is_full_refund: true, reason: 'refund' }]);
  });

  it('购买要管理员处理时不撤销，选了不再发送后也不撤销；没退钱的不报', async () => {
    await turnOn({ onead: 1 });
    await paid('a');
    await paid('b', { subject: 'sub-bob' });
    await paid('c', { subject: 'sub-c' });
    oneAd = () => Response.json({ status: 'unrewarded', reason: 'site_disabled' });
    await reports.sendReports();
    oneAd = () => Response.json({ status: 'pending' });
    await reports.retryReport('onead:purchase:sub-bob');
    await reports.retryReport('onead:purchase:sub-c');
    await reports.sendReports();
    await refund('a', 2900);
    await refund('b', 0);
    await refund('c', 100);
    await reports.sendReports();
    expect(await reports.dropReport('onead:purchase:sub-alice')).toBe(true);
    await reports.sendReports();
    expect(reverses()).toMatchObject([{ order_id: 'c', refund_amount: 100, is_full_refund: false }]);
  });

  it('撤销接口没打开时一直等，不算次数；找不到记录时看当时有没有奖励', async () => {
    await turnOn({ onead: 1 });
    oneAd = () => Response.json({ rewarded: false, status: 'unrewarded', reason: 'user_already_attributed' });
    await paid('a');
    await reports.sendReports();
    oneAd = () => Response.json({ status: 'pending' });
    await paid('b', { subject: 'sub-bob' });
    await reports.sendReports();
    await refund('a', 2900);
    await refund('b', 2900);
    reverse = () => Response.json({ error: 'reverse_not_enabled' }, { status: 503 });
    for (let i = 0; i < 12; i++) {
      await reports.sendReports();
      await due();
    }
    const reversed = async () => (await rows()).filter((r) => r.id.startsWith('onead:reverse'));
    expect(await reversed()).toMatchObject([{ status: 'pending', attempts: 0 }, { status: 'pending', attempts: 0 }]);
    reverse = () => Response.json({ error: 'conversion_not_found' }, { status: 404 });
    await reports.sendReports();
    expect(await reversed()).toMatchObject([
      { id: 'onead:reverse:a:refund', status: 'done' },
      { id: 'onead:reverse:b:refund', status: 'attention' },
    ]);
  });

  it('几个进程交错时不提前重发', async () => {
    await turnOn({ onead: 1 });
    await paid('a', { at: 1 });
    await paid('b', { at: 2, subject: 'sub-bob' });
    let nested = false;
    const real = globalThis.fetch;
    oneAd = () => new Response('', { status: 502 });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!nested) {
        nested = true;
        // 第一个还在发的时候，另一个进程发了后面那个并放回去
        await reports.sendReports();
      }
      return real(url, init);
    });
    await reports.sendReports();
    expect(purchases()).toHaveLength(2);
  });

  it('经推荐新注册的：打开后由定时任务报告，不带邮箱，重复登记只发一次', async () => {
    await turnOn({});
    expect(await reports.reportSignup('sub-new', CLICK)).toBe(false);
    await turnOn({ onead: 1 });
    expect(await reports.reportSignup('sub-new', CLICK)).toBe(true);
    await reports.reportSignup('sub-new', CLICK);
    await reports.sendReports();
    await reports.sendReports();
    expect(purchases()).toEqual([{ click_id: CLICK, event: 'signup', user_id: 'sub-new' }]);
  });

  it('人工开通的订单：报实际付款时间；开通给别人时不算推荐', async () => {
    await turnOn({ onead: 1, onetrack: 1 });
    await db.execute("INSERT OR IGNORE INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES ('oa', 'alice', 'profilehub', 'sub-alice', '')");
    const waiting = async (id: string, subject: string) => {
      await paid(id, { at: 1_700_000_000_000, subject });
      await db.execute("UPDATE billing_orders SET status = 'review' WHERE id = ?", [id]);
      await admin.resolveReview(id, { email: 'alice@test.local', months: 1, reason: 'x' }, 'admin');
    };
    await waiting('a', 'sub-alice');
    await reports.sendReports();
    expect(purchases()).toMatchObject([{ order_id: 'a', occurred_at: 1_700_000_000 }]);
    expect(events()).toMatchObject([{ timestamp: 1_700_000_000 }]);

    for (const table of ['billing_orders', 'billing_deliveries']) await db.execute(`DELETE FROM ${table}`);
    await waiting('b', 'sub-bob');
    await reports.sendReports();
    expect(purchases()).toHaveLength(1);
    expect(events().at(-1)?.properties).toMatchObject({ order_id: 'b', has_affiliate: false });
  });

  it('OneTrack 报每次付款和退款，用真实时间', async () => {
    await turnOn({ onetrack: 1 });
    await paid('a', { at: 1_700_000_000_000 });
    await paid('b', { at: 1_700_000_500_000, click: null });
    await reports.sendReports();
    await refund('b', 1000);
    await reports.sendReports();
    await reports.sendReports();
    const base = { plan_id: 'pro', currency: 'CNY' };
    expect(events()).toMatchObject([
      { event: 'order_paid', event_id: 'order_paid:a', timestamp: 1_700_000_000, userId: 'alice', properties: { ...base, order_id: 'a', amount_cents: 2900, months: 1, is_first_purchase: true, has_affiliate: true } },
      { event: 'order_paid', timestamp: 1_700_000_500, properties: { ...base, order_id: 'b', is_first_purchase: false, has_affiliate: false } },
      { event: 'order_refunded', event_id: 'order_refunded:b:refund', properties: { ...base, order_id: 'b', amount_cents: 1000, is_full_refund: false } },
    ]);
  });

  it('更早的付款后来才核对到，也只有一笔算第一次', async () => {
    await turnOn({ onetrack: 1 });
    await paid('b', { at: 200 });
    await reports.sendReports();
    await paid('a', { at: 100 });
    await reports.sendReports();
    expect(events().map((e) => e.properties.is_first_purchase)).toEqual([true, false]);
  });

  it('打开以前付的款，退款也不报', async () => {
    await turnOn({ onetrack: 1000 });
    await paid('a', { at: 500 });
    await refund('a', 2900);
    await reports.sendReports();
    expect(events()).toEqual([]);
  });

  it('OneTrack 没有回复或发到一半断开时原样重发，账号注销也不变；付款报成功了才报退款', async () => {
    await turnOn({ onetrack: 1 });
    await paid('a');
    oneTrack = () => {
      throw new Error('timeout');
    };
    await reports.sendReports();
    await db.execute("UPDATE billing_orders SET user_id = NULL");
    await refund('a', 2900);
    await db.execute("UPDATE billing_deliveries SET status = 'sending', next_attempt_at = 0");
    oneTrack = () => Response.json({ accepted: 0, duplicates: 1 });
    await reports.sendReports();
    expect(events().map((e) => e.event)).toEqual(['order_paid', 'order_paid']);
    expect(events()[1]).toEqual(events()[0]);
    await reports.sendReports();
    expect(events().at(-1)).toMatchObject({ event_id: 'order_refunded:a:refund', userId: 'alice' });
  });

  it.each([207, 409, 422, 401])('OneTrack 返回 %s 时转给管理员，不重发', async (status) => {
    await turnOn({ onetrack: 1 });
    await paid('a');
    oneTrack = () => new Response('{}', { status });
    await reports.sendReports();
    await due();
    await reports.sendReports();
    expect(events()).toHaveLength(1);
    expect(await reports.listFailedReports()).toMatchObject([{ orderId: 'a', result: `HTTP ${status}` }]);
  });

  it('记下 OneTrack 拒绝的原因', async () => {
    await turnOn({ onetrack: 1 });
    await paid('a');
    oneTrack = () => Response.json({ rejected: 1, errors: [{ index: 0, event: 'order_paid', reason: 'unknown_event' }] }, { status: 422 });
    await reports.sendReports();
    expect(await reports.listFailedReports()).toMatchObject([{ kind: 'order_paid', result: 'HTTP 422 unknown_event' }]);
  });

  it('OneAd 收下了但回复没读完时再发一次，记下对方说已经收到过', async () => {
    await turnOn({ onead: 1 });
    await paid('a');
    oneAd = () => new Response(new ReadableStream({ start: (c) => c.error(new Error('timeout')) }));
    await reports.sendReports();
    expect(await rows()).toMatchObject([{ status: 'pending', attempts: 1 }]);
    await due();
    oneAd = () => Response.json({ ok: true, rewarded: false, status: 'pending', duplicate: true });
    await reports.sendReports();
    expect(await rows()).toMatchObject([{ status: 'done', result: 'pending (duplicate)' }]);
  });

  it('次数用完后点重新发送，出错仍会继续重试；发过的不会因为已退款就取消', async () => {
    await turnOn({ onead: 1 });
    await paid('a');
    oneAd = () => new Response('', { status: 502 });
    for (let i = 0; i < 10; i++) {
      await reports.sendReports();
      await due();
    }
    expect(await reports.listFailedReports()).toMatchObject([{ kind: 'purchase' }]);
    await refund('a', 2900);
    await reports.retryReport('onead:purchase:sub-alice');
    await reports.sendReports();
    expect(purchases()).toHaveLength(11);
    expect(await rows()).toMatchObject([{ status: 'pending', attempts: 2 }]);
  });

  it('注销账号时删掉推荐注册的记录，付款的留着', async () => {
    await turnOn({ onead: 1 });
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('carol', 'c@test.local', 'carol', 1, '', '')");
    await db.execute("INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES ('oc', 'carol', 'profilehub', 'sub-carol', '')");
    await reports.reportSignup('sub-carol', CLICK);
    await paid('c', { subject: 'sub-carol' });
    await reports.sendReports();
    const { deleteUser } = await import('@/lib/persistence/data');
    await deleteUser('carol');
    expect(await rows()).toMatchObject([{ id: 'onead:purchase:sub-carol' }]);
  });

  it.each([408, 429, 500])('OneTrack 返回 %s 时过会儿再发', async (status) => {
    await turnOn({ onetrack: 1 });
    await paid('a');
    oneTrack = () => new Response('{}', { status });
    await reports.sendReports();
    expect(await rows()).toMatchObject([{ status: 'pending', attempts: 1 }]);
  });

  it('同时执行两次只发一次', async () => {
    await turnOn({ onead: 1, onetrack: 1 });
    await paid('a');
    await Promise.all([reports.sendReports(), reports.sendReports()]);
    expect([purchases().length, events().length]).toEqual([1, 1]);
  });

  it('打开的时间由服务器记，再保存不会变', async () => {
    await settings.saveBillingSettings(structuredClone(settings.DEFAULT_BILLING_SETTINGS));
    const { PUT } = await import('@/app/api/admin/billing/route');
    const put = async (reportsOn: object) => {
      const { settings: view } = await (await (await import('@/app/api/admin/billing/route')).GET()).json();
      return (await PUT(new NextRequest('http://x/', { method: 'PUT', body: JSON.stringify({ ...view, channels: { afdian: { userId: '' } }, reports: reportsOn }) }))).json();
    };
    const first = (await put({ onead: 0, onetrack: null })).settings.reports;
    expect(first.onead).toBeGreaterThan(Date.now() - 60_000);
    expect(first.onetrack).toBeNull();
    expect((await put({ onead: 0, onetrack: null })).settings.reports).toEqual(first);
    // 旧页面不带这一项
    expect((await put(undefined as never)).settings.reports).toEqual(first);
  });
});

describe('条款页面', () => {
  it('两种语言都有，联系方式不当成 Markdown', async () => {
    const { loadLegal } = await import('@/lib/legal-docs');
    const { LEGAL } = await import('@/lib/legal-pages');
    const { loadDoc } = await import('@/lib/help-docs');
    for (const locale of ['zh-CN', 'en']) {
      for (const page of LEGAL) {
        const text = loadLegal(page, locale, { contact: '[x](http://evil)', graceDays: 9 });
        expect(text).toContain('\\[x\\]\\(http://evil\\)');
        expect(text).not.toMatch(/\{\w+\}/);
        expect(loadLegal(page, locale, { contact: 'https://t.me/foo_bar?a=1&b=2', graceDays: 9 })).toContain('https://t.me/foo_bar?a=1&b=2');
      }
    }
    expect(loadDoc(['legal', 'en', 'terms'], 'en')).toBeNull();
  });
});
