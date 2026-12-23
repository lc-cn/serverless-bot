import { createHmac } from 'node:crypto';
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
const HUB = 'https://accesshub.test';
const DAY = 86_400_000;
const PAID = { maxBotsPerUser: 9, maxFlowsPerUser: 9, maxTriggersPerUser: 9, maxJobsPerUser: 9, maxScheduledTasksPerUser: 9, callApiPerMinutePerUser: 9, aiRequestsPerMinutePerUser: 9, botActionsPerMinutePerUser: 9 };
const FORM = { enabled: true, baseUrl: HUB, product: 'Pro', token: 'ahp_test', signingSecret: 'ahs_test', limits: PAID };

let db: typeof import('@/lib/data-layer').db;
let plan: typeof import('@/lib/billing/plan');
let events: typeof import('@/lib/billing/accesshub-events');
let settings: typeof import('@/lib/billing/accesshub-settings');
let hook: typeof import('@/app/api/accesshub/events/route');
let admin: typeof import('@/app/api/admin/accesshub/route');

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  plan = await import('@/lib/billing/plan');
  events = await import('@/lib/billing/accesshub-events');
  settings = await import('@/lib/billing/accesshub-settings');
  hook = await import('@/app/api/accesshub/events/route');
  admin = await import('@/app/api/admin/accesshub/route');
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
  await db.execute("DELETE FROM platform_settings WHERE id = 'accesshub_sync'");
  await settings.saveAccessHubSettings(FORM);
  plan.clearPlanCache();
});

function event(over: { grant?: string; type?: string; product?: string; sub?: string; issuer?: string; months?: number; at?: number } = {}) {
  return {
    id: `evt-${over.grant ?? 'g1'}-${over.type ?? 'c'}`,
    type: over.type ?? 'purchase.completed',
    version: 1,
    sequence: 1,
    occurredAt: new Date(over.at ?? Date.now()).toISOString(),
    application: 'bot',
    data: {
      grantId: over.grant ?? 'g1',
      product: over.product ?? 'Pro',
      months: over.months ?? 1,
      buyer: { issuer: over.issuer ?? ISSUER, subject: over.sub ?? 'sub-alice' },
    },
  };
}

async function push(body: unknown, { secret = 'ahs_test', age = 0, sent }: { secret?: string; age?: number; sent?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000) - age);
  const res = await hook.POST(
    new NextRequest('http://test.local/api/accesshub/events', {
      method: 'POST',
      body: sent ?? raw,
      headers: {
        'x-accesshub-event-id': 'e1',
        'x-accesshub-timestamp': ts,
        'x-accesshub-signature': `v1=${createHmac('sha256', secret).update(`e1.${ts}.${raw}`).digest('hex')}`,
      },
    })
  );
  return res.status;
}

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

describe('购买通知', () => {
  it('开通后上限提高，只影响买家', async () => {
    expect(await plan.getPaidLimits('alice')).toBeNull();
    expect(await push(event())).toBe(200);
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
    expect(await plan.getPaidLimits('bob')).toBeNull();
  });

  it('重复通知只算一次', async () => {
    const e = event();
    await push(e);
    const first = await plan.getPlanExpiresAt('alice');
    await push(e);
    expect(await plan.getPlanExpiresAt('alice')).toBe(first);
  });

  it.each([[['c', 'r']], [['r', 'c']], [['r', 'c', 'c']]])('撤销后失效，顺序 %j', async (order) => {
    for (const o of order) {
      expect(await push(event({ type: o === 'c' ? 'purchase.completed' : 'purchase.revoked' }))).toBe(200);
    }
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });

  it('只撤销其中一份时，另一份仍有效', async () => {
    await push(event({ grant: 'g1' }));
    await push(event({ grant: 'g2', months: 2 }));
    await push(event({ grant: 'g1', type: 'purchase.revoked' }));
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
  });

  it.each([
    ['已过期', { at: Date.now() - 40 * DAY }],
    ['其他商品', { product: 'pro' }],
    ['其他 ProfileHub', { issuer: 'https://other.test' }],
  ])('%s 不提高上限', async (_name, over) => {
    expect(await push(event(over))).toBe(200);
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });

  it('先购买、后关联账号也能生效', async () => {
    const { linkOAuthAccount, unlinkOAuthAccount } = await import('@/lib/persistence/data');
    await push(event({ sub: 'sub-late' }));
    const link = await linkOAuthAccount({ userId: 'bob', provider: 'profilehub', providerAccountId: 'sub-late' });
    expect(await plan.getPaidLimits('bob')).toEqual(PAID);
    await unlinkOAuthAccount(link.id, 'bob');
  });

  it('签名、时间或正文不对时拒绝', async () => {
    expect(await push(event(), { secret: 'other' })).toBe(401);
    expect(await push(event(), { age: 400 })).toBe(401);
    expect(await push(event(), { age: -400 })).toBe(401);
    expect(await push(event(), { sent: JSON.stringify(event({ months: 12 })) })).toBe(401);
    expect(await plan.getPlanExpiresAt('alice')).toBeNull();
  });

  it('内容不完整时返回 400，不认识的事件类型忽略', async () => {
    expect(await push({ ...event(), data: {} })).toBe(400);
    expect(await push(event({ months: 0 }))).toBe(400);
    expect(await push({ type: 'project.updated' })).toBe(200);
  });

  it('停用后不接收，用户回到免费版', async () => {
    await push(event());
    await settings.saveAccessHubSettings({ ...FORM, enabled: false });
    expect(await push(event({ grant: 'g2' }))).toBe(503);
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });
});

describe('付费版上限生效的位置', () => {
  it('不会低于免费版', async () => {
    const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxBotsPerUser: 0, maxFlowsPerUser: 50, maxJobsPerUser: 1 });
    await push(event());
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
    await push(event());
    expect(await add('j2')).toBeNull();
    await push(event({ type: 'purchase.revoked' }));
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
    await push(event());
    expect(await uses('bob')).toBe(2);
    expect(await uses('alice')).toBe(9);
  });
});

describe('定时读取', () => {
  const page = (list: unknown[], nextCursor: number, hasMore = false) =>
    new Response(JSON.stringify({ events: list, nextCursor, hasMore }));

  it('逐页读取并记住位置，坏事件不挡住后面的', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      urls.push(url);
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer ahp_test');
      expect(init.redirect).toBe('error');
      if (url.includes('after=0&')) return page([{ ...event(), data: null }], 1, true);
      return url.includes('after=1&') ? page([event()], 2) : page([], 2);
    });
    expect(await events.syncPurchases()).toBe(2);
    expect(await plan.getPaidLimits('alice')).toEqual(PAID);
    expect(await events.syncPurchases()).toBe(0);
    expect(urls.map((u) => new URL(u).searchParams.get('after'))).toEqual(['0', '1', '2']);

    expect((await settings.getAccessHubSync())?.skipped).toBe(1);

    // 手动读取时从头重试跳过的事件
    vi.stubGlobal('fetch', async (url: string) => (url.includes('after=0&') ? page([event()], 2) : page([], 2)));
    expect(await events.syncPurchases({ retrySkipped: true })).toBe(1);
    expect(await settings.getAccessHubSync()).toMatchObject({ skipped: 0, cursor: 2 });

    await settings.saveAccessHubSettings({ ...FORM, token: 'ahp_new' });
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toContain('after=0&');
      return page([], 0);
    });
    await events.syncPurchases();
  });

  it('间隔内不重复读取，失败时不抛错', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    await events.syncPurchasesIfDue();
    await events.syncPurchasesIfDue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await settings.getAccessHubSync())?.ok).toBe(false);
  });
});

describe('设置接口', () => {
  const put = async (body: object) => {
    const res = await admin.PUT(new NextRequest('http://test.local/', { method: 'PUT', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };

  it('不返回令牌和密钥，数据库里是密文', async () => {
    const text = JSON.stringify(await (await admin.GET()).json());
    expect(text).toContain('"hasToken":true');
    expect(text).not.toMatch(/ahp_|ahs_/);
    const row = await db.queryOne<{ settings_json: string }>("SELECT settings_json FROM platform_settings WHERE id = 'accesshub'");
    expect(row?.settings_json).not.toMatch(/ahp_|ahs_/);
  });

  it('留空保留原来的令牌，换地址时必须重新填写', async () => {
    const blank = { ...FORM, token: '', signingSecret: '' };
    expect((await put(blank)).status).toBe(200);
    expect(await settings.getAccessHubSettings()).toEqual(FORM);
    expect(await put({ ...blank, baseUrl: 'https://other.test' })).toMatchObject({ status: 400, body: { error: 'incomplete' } });
    expect(await put({ ...FORM, baseUrl: 'http://other.test' })).toMatchObject({ status: 400, body: { error: 'invalidUrl' } });
    expect(await put({ ...FORM, limits: { ...PAID, maxBotsPerUser: null } })).toMatchObject({ status: 400, body: { error: 'invalid' } });
  });

  it('留空时以数据库里的令牌为准，不用缓存', async () => {
    await settings.getAccessHubSettings();
    // 另一个实例刚换了令牌
    const { sealString } = await import('@/lib/crypto/secret-box');
    await db.execute("UPDATE platform_settings SET settings_json = ? WHERE id = 'accesshub'", [
      JSON.stringify(settings.mapAccessHubSecrets({ ...FORM, token: 'ahp_other' }, sealString)),
    ]);
    expect((await put({ ...FORM, token: '', signingSecret: '' })).status).toBe(200);
    expect((await settings.readAccessHubSettings()).token).toBe('ahp_other');
  });

  it('没有平台设置权限时拒绝', async () => {
    state.user = { id: 'alice', permissions: [] };
    expect((await admin.GET()).status).toBe(403);
    expect((await admin.POST()).status).toBe(403);
    expect((await put(FORM)).status).toBe(403);
  });

  it('重新加密时包含令牌', async () => {
    const { encryptStoredCredentials } = await import('@/lib/persistence/encrypt-credentials');
    expect((await encryptStoredCredentials()).failed).toEqual([]);
    const { openString } = await import('@/lib/crypto/secret-box');
    const row = await db.queryOne<{ settings_json: string }>("SELECT settings_json FROM platform_settings WHERE id = 'accesshub'");
    expect(settings.mapAccessHubSecrets(JSON.parse(row!.settings_json), openString)).toEqual(FORM);
  });
});
