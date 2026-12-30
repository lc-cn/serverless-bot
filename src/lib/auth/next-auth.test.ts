import { NextRequest } from 'next/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** 用真实数据库：User 对象不带密码哈希，模拟的账号测不出真实判断 */

const h = vi.hoisted(() => ({ config: undefined as any, role: undefined as string | undefined, open: true, broken: false, link: '', click: '', sessionUser: '', webhookSecret: 'whs' as string | undefined }));

vi.mock('next-auth', () => ({
  CredentialsSignin: class extends Error {},
  default: (build: unknown) => {
    h.config = build;
    return { handlers: {}, auth: async () => ({ user: { id: h.sessionUser } }), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'onead_click_id' ? h.click && { value: h.click } : h.link ? { value: h.link } : undefined), delete: () => undefined }),
}));
vi.mock('./auth-settings', async (original) => ({
  ...(await original<typeof import('./auth-settings')>()),
  getAuthSettings: async () => {
    if (h.broken) throw new Error('坏了');
    return {
    registrationEnabled: h.open,
    providers: { profilehub: { enabled: true, clientId: 'cid', clientSecret: 's', baseUrl: 'https://id.example.com', adminRole: h.role, webhookSecret: h.webhookSecret } },
    };
  },
}));

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-auth-'));
let storage: typeof import('@/lib/persistence').storage;
let db: typeof import('@/lib/data-layer').db;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  ({ storage } = await import('@/lib/persistence'));
  await import('./next-auth');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
let email = '';
let lastUser: { email?: string | null } = {};
const createAccount = (extra: object = {}) =>
  storage.createUser({ name: 'u', email, roleIds: ['member'], isActive: true, ...extra });

const signIn = async (verified = true, tokens: object = {}) => {
  const user: { id?: string; email?: string } = { email };
  const ok = await (await h.config()).callbacks.signIn({
    user,
    account: { provider: 'profilehub', ...tokens },
    profile: { sub: `ext-${n}`, email, email_verified: verified },
  });
  lastUser = user;
  return ok ? user.id : false;
};

describe('ProfileHub 登录', () => {
  beforeEach(() => {
    email = `u${++n}@test.local`;
  });

  it('按 OIDC 配置，并校验 PKCE、state 和 nonce', async () => {
    const providers = (await h.config()).providers as { id: string }[];
    expect(providers.find((p) => p.id === 'profilehub')).toMatchObject({
      type: 'oidc',
      issuer: 'https://id.example.com',
      checks: ['pkce', 'state', 'nonce'],
    });
  });

  it('首次登录新建账号，之后按 sub 找到同一个账号', async () => {
    const id = await signIn(true);
    expect(id).toBeTruthy();
    email = `changed${n}@test.local`;
    expect(await signIn(true)).toBe(id);
  });

  it('经推荐新注册时记下，之后登录和绑定不记；打开前沿用原来的方式', async () => {
    const { DEFAULT_BILLING_SETTINGS, saveBillingSettings } = await import('@/lib/billing/billing-settings');
    const saved = () => db.query('SELECT id, order_id, payload FROM billing_deliveries');
    const calls: string[] = [];
    vi.stubEnv('ONEAD_POSTBACK_SECRET', 'x');
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(String(init.body));
      return new Response('{}');
    });
    h.click = 'click-12345678';
    await signIn();
    expect(await saved()).toEqual([]);
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    await saveBillingSettings({ ...DEFAULT_BILLING_SETTINGS, reports: { onead: 1, onetrack: null } });
    await signIn();
    expect(await saved()).toEqual([]);
    email = `u${++n}@test.local`;
    await signIn();
    await signIn();
    const sub = `ext-${n}`;
    expect(await saved()).toEqual([{ id: `onead:signup:${sub}`, order_id: '', payload: JSON.stringify({ click_id: h.click, event: 'signup', user_id: sub }) }]);

    email = `u${++n}@test.local`;
    const { signProfilehubLink } = await import('./oauth-link-cookie');
    const { id } = await createAccount();
    h.link = signProfilehubLink(id);
    h.sessionUser = id;
    expect(await signIn()).toBe(id);
    expect(await saved()).toHaveLength(1);
    expect(calls).toHaveLength(1);

    // 写不进去也能注册
    await db.execute('ALTER TABLE billing_deliveries RENAME TO gone');
    h.link = h.sessionUser = '';
    email = `u${++n}@test.local`;
    expect(await signIn()).toBeTruthy();
    await db.execute('ALTER TABLE gone RENAME TO billing_deliveries');
    h.click = '';
    vi.unstubAllGlobals();
    vi.stubEnv('ONEAD_POSTBACK_SECRET', '');
  });

  it('没开放新用户时，只有登录过的能进', async () => {
    const id = await signIn();
    h.open = false;
    expect(await signIn()).toBe(id);
    email = `u${++n}@test.local`;
    expect(await signIn()).toBe(false);
    h.open = true;
  });

  it('停用的账号不能登录', async () => {
    const id = (await signIn()) as string;
    await storage.updateUser(id, { isActive: false });
    expect(await signIn()).toBe(false);
  });

  it('只有应急管理员能用密码登录', async () => {
    const { hashPassword } = await import('./password-hash');
    const passwordHash = await hashPassword('password123');
    await createAccount({ passwordHash });
    const boss = await createAccount({ email: 'boss@test.local', passwordHash, roleIds: ['super_admin'] });
    const provider = (await h.config()).providers.find((p: { options?: { id: string } }) => p.options?.id === 'credentials-password');
    const login = (identifier: string) => provider.options.authorize({ identifier, password: 'password123' }, new Request('http://x/'));
    expect(await login(email)).toBeNull();
    expect((await login('boss@test.local')).id).toBe(boss.id);
  });

  it('不按邮箱匹配已有账号，也不新建重复账号', async () => {
    const { id } = await createAccount();
    expect(await signIn(true)).toBe(false);
    expect(await storage.listOAuthAccountsForUser(id)).toEqual([]);
  });

  it('没验证过的邮箱不保存，也不占用别人的邮箱', async () => {
    const { id } = await createAccount();
    const created = await signIn(false);
    expect(created).toBeTruthy();
    expect(created).not.toBe(id);
    expect((await storage.getUser(created as string))?.email).toBeFalsy();
    expect(lastUser.email).toBeNull();
  });

  it('只绑定到当前登录的账号', async () => {
    const { signProfilehubLink } = await import('./oauth-link-cookie');
    const { id } = await createAccount({ passwordHash: 'hash' });
    h.link = signProfilehubLink(id);
    h.sessionUser = 'someone-else';
    expect(await signIn(true)).toBe(false);
    h.sessionUser = id;
    expect(await signIn(true)).toBe(id);
    h.link = h.sessionUser = '';
  });
});

describe('ProfileHub 停用通知', () => {
  const issuer = 'https://id.example.com';
  const EVENTS = { 'http://schemas.openid.net/event/backchannel-logout': {} };
  let keys: Awaited<ReturnType<typeof generateKeyPair>>;
  let online = true;

  beforeAll(async () => {
    keys = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k', alg: 'RS256', use: 'sig' };
    vi.stubGlobal('fetch', async (url: string | URL) => {
      if (!online) throw new TypeError('fetch failed');
      return Response.json(
        String(url).endsWith('/jwks.json')
          ? { keys: [jwk] }
          : { issuer, jwks_uri: `${issuer}/.well-known/jwks.json` }
      );
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  const now = () => Math.floor(Date.now() / 1000);
  const sign = (sub: string, claims: object = {}, typ = 'logout+jwt', key = keys.privateKey) =>
    new SignJWT({ iss: issuer, aud: 'cid', jti: 'j', toe: now(), events: EVENTS, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k', typ })
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(key);
  const notify = async (token: string) => {
    const { POST } = await import('@/app/api/auth/oauth/profilehub/logout/route');
    const body = new URLSearchParams({ logout_token: token });
    return (await POST(new NextRequest('http://x/', { method: 'POST', body }))).status;
  };
  /** 过了检查间隔后，会话是否还有效 */
  const isAlive = async (id: string, signedInAt?: number) => {
    const { callbacks } = await h.config();
    const token = await callbacks.jwt({ token: { id, signedInAt, userCheckedAt: 0 } });
    return !token.revoked;
  };

  it('暂时取不到公钥时返回 503，让对方重试', async () => {
    online = false;
    expect(await notify(await sign('nobody'))).toBe(503);
    online = true;
    expect(await notify(await sign('nobody'))).toBe(200);
  });

  it('停用前的会话失效，之后重新登录的有效，重复和晚到的通知不影响', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const toe = now();
    expect(await isAlive(id)).toBe(true);
    expect(await notify(await sign(`ext-${n}`, { toe }))).toBe(200);
    expect(await notify(await sign(`ext-${n}`, { toe: toe - 100 }))).toBe(200);
    expect(await isAlive(id)).toBe(false);
    expect(await isAlive(id, toe)).toBe(false);
    expect(await isAlive(id, toe + 1)).toBe(true);
  });

  it('解绑后，停用前的会话仍然失效', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const toe = now();
    await notify(await sign(`ext-${n}`, { toe }));
    const [linked] = await storage.listOAuthAccountsForUser(id);
    expect(await storage.unlinkOAuthAccount(linked.id, id)).toBe(true);
    expect(await isAlive(id, toe)).toBe(false);
    expect(await isAlive(id, toe + 1)).toBe(true);
  });

  it('ProfileHub 登录用它签发的时间', async () => {
    const { callbacks } = await h.config();
    const jwt = (provider: string) =>
      callbacks.jwt({ token: {}, user: { id: 'x' }, account: { provider }, profile: { iat: 123 } });
    expect((await jwt('profilehub')).signedInAt).toBe(123);
    expect((await jwt('credentials-password')).signedInAt).toBeGreaterThan(123);
  });

  it('登录时记下时间', async () => {
    const { callbacks } = await h.config();
    const token = await callbacks.jwt({ token: {}, user: { id: 'x' } });
    expect(token.signedInAt).toBeGreaterThanOrEqual(now() - 1);
  });

  it('不合格的令牌返回 400，不影响会话', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const sub = `ext-${n}`;
    const other = await generateKeyPair('RS256');
    const bad = [
      'x',
      await sign(sub, { iss: 'https://other.example.com' }),
      await sign(sub, { aud: 'other' }),
      await sign(sub, { nonce: 'n' }),
      await sign(sub, { events: {} }),
      await sign(sub, {}, 'JWT'),
      await sign(sub, {}, 'logout+jwt', other.privateKey),
    ];
    for (const token of bad) expect(await notify(token)).toBe(400);
    expect(await isAlive(id)).toBe(true);
  });

  it('事件时间写成将来时，不影响之后的登录', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    expect(await notify(await sign(`ext-${n}`, { toe: now() + 9999 }))).toBe(200);
    expect(await isAlive(id, now() + 2)).toBe(true);
  });
});

describe('OneID 用户事件通知', () => {
  const now = () => Math.floor(Date.now() / 1000);
  type Options = { secret?: string; timestamp?: number; signed?: boolean };
  /** 按 OneID 文档的格式签名并发送 */
  const send = async (body: object | string, { secret = 'whs', timestamp = now(), signed = true }: Options = {}) => {
    const { POST } = await import('@/app/api/webhooks/oneid/route');
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-OneID-Timestamp': String(timestamp) };
    if (signed) {
      headers['X-OneID-Signature-256'] = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`;
    }
    return (await POST(new NextRequest('http://x/', { method: 'POST', body: raw, headers }))).status;
  };
  const disabled = (sub: string, extra: object = {}) => ({
    id: 'd', event: 'user.status.changed', client_id: 'cid', sub, occurred_at: now(), data: { status: 'disabled' }, ...extra,
  });
  /** 过了检查间隔后，会话是否还有效 */
  const isAlive = async (id: string, signedInAt?: number) => {
    const { callbacks } = await h.config();
    const token = await callbacks.jwt({ token: { id, signedInAt, userCheckedAt: 0 } });
    return !token.revoked;
  };

  it('没填通知密钥时返回 503，让对方重试', async () => {
    h.webhookSecret = undefined;
    expect(await send(disabled('nobody'))).toBe(503);
    h.webhookSecret = 'whs';
    expect(await send(disabled('nobody'))).toBe(200);
  });

  it('测试通知和不认识的事件只确认收到，不影响会话', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    expect(await send({ id: 'p', event: 'ping', client_id: 'cid', occurred_at: now(), data: { zen: '' } })).toBe(200);
    expect(await send(disabled(`ext-${n}`, { event: 'user.identity.updated', data: { provider: 'qq' } }))).toBe(200);
    expect(await isAlive(id, 1)).toBe(true);
  });

  it('停用前的会话失效，之后重新登录的有效，重复和晚到的通知不影响', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const toe = now();
    expect(await isAlive(id)).toBe(true);
    expect(await send(disabled(`ext-${n}`, { occurred_at: toe }))).toBe(200);
    expect(await send(disabled(`ext-${n}`, { occurred_at: toe - 100 }))).toBe(200);
    expect(await isAlive(id)).toBe(false);
    expect(await isAlive(id, toe)).toBe(false);
    expect(await isAlive(id, toe + 1)).toBe(true);
  });

  it.each([
    ['退出所有应用', { event: 'user.sessions.revoked', data: { reason: 'user_request' } }],
    ['改密码', { event: 'user.sessions.revoked', data: { reason: 'password_changed' } }],
    ['恢复账号（停用没送达）', { data: { status: 'enabled' } }],
  ])('%s：以前的登录失效，账号照常，重新登录有效，重复和晚到的不影响', async (_name, extra) => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const at = now();
    for (const occurred_at of [at, at, at - 100]) expect(await send(disabled(`ext-${n}`, { ...extra, occurred_at }))).toBe(200);
    expect(await isAlive(id, at)).toBe(false);
    expect(await isAlive(id, at + 1)).toBe(true);
    expect(await signIn(true)).toBe(id);
    expect(await send(disabled('nobody', extra))).toBe(200);
    expect(await send({ ...disabled('x', extra), sub: undefined })).toBe(400);
  });

  it('签名不对、过期或内容不合格的通知被拒绝，不影响会话', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    const sub = `ext-${n}`;
    expect(await send(disabled(sub), { secret: 'other' })).toBe(401);
    expect(await send(disabled(sub), { signed: false })).toBe(401);
    expect(await send(disabled(sub), { timestamp: now() - 600 })).toBe(401);
    expect(await send(disabled(sub, { client_id: 'other' }))).toBe(400);
    expect(await send(disabled(sub, { sub: undefined }))).toBe(400);
    expect(await send('x')).toBe(400);
    expect(await isAlive(id, 1)).toBe(true);
  });

  it('事件时间写成将来时，不影响之后的登录', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true)) as string;
    expect(await send(disabled(`ext-${n}`, { occurred_at: now() + 9999 }))).toBe(200);
    expect(await isAlive(id, now() + 2)).toBe(true);
  });
});

describe('管理员由 ProfileHub 的角色决定', () => {
  const MINUTE = 60_000;
  let codes: string[] = [];
  let status = 200;
  let refreshes = 0;
  let refreshOk = true;
  const tokens = () => ({ access_token: 'access-token-1', refresh_token: 'refresh-token-1', expires_at: Math.floor(Date.now() / 1000) + 3600 });
  const isAdmin = async (id: string) => (await import('./admin')).isAdmin(id);

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/oauth/token')) {
        refreshes++;
        return refreshOk
          ? Response.json({ access_token: `a${refreshes + 1}`, refresh_token: `r${refreshes + 1}`, expires_in: 3600 })
          : Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      expect(new Headers(init.headers).get('authorization')).toMatch(/^Bearer (a\d|access-token-1)$/);
      return status === 200 ? Response.json({ sub: `ext-${n}`, role_codes: codes }) : new Response('', { status });
    });
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    email = `u${++n}@test.local`;
    h.role = 'boss';
    codes = ['boss'];
    status = 200;
    refreshes = 0;
    refreshOk = true;
  });
  afterEach(() => {
    h.role = undefined;
  });
  const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('设了角色才申请权限范围', async () => {
    const scope = async () => (await h.config()).providers.find((p: { id: string }) => p.id === 'profilehub').authorization.params.scope;
    expect(await scope()).toBe('openid profile email offline_access permissions');
    h.role = undefined;
    expect(await scope()).toBe('openid profile email');
  });

  it('有角色的是管理员，没有的是普通用户，令牌加密保存', async () => {
    const id = (await signIn(true, tokens())) as string;
    expect((lastUser as { permissions?: string[] }).permissions).toContain('users:update');
    expect(await isAdmin(id)).toBe(true);
    const [account] = await storage.listOAuthAccountsForUser(id);
    expect(JSON.stringify(account.metadata)).not.toMatch(/token-1/);

    email = `u${++n}@test.local`;
    codes = ['clerk'];
    const other = (await signIn(true, tokens())) as string;
    expect((lastUser as { permissions?: string[] }).permissions).not.toContain('users:update');
    expect((await storage.listOAuthAccountsForUser(other))[0].metadata?.admin).toBeUndefined();
  });

  it('收回角色一分钟后失效，不能自己恢复', async () => {
    const id = (await signIn(true, tokens())) as string;
    codes = [];
    expect(await isAdmin(id)).toBe(true);
    wait(MINUTE + 1);
    expect(await isAdmin(id)).toBe(false);
    codes = ['boss'];
    expect(await isAdmin(id)).toBe(false);
    await signIn(true, tokens());
    expect(await isAdmin(id)).toBe(true);
  });

  it('令牌过期时只刷新一次，同时来的请求不会重复使用', async () => {
    const id = (await signIn(true, tokens())) as string;
    wait(61 * MINUTE);
    const results = await Promise.all([isAdmin(id), isAdmin(id), isAdmin(id)]);
    expect(results).toContain(true);
    expect(refreshes).toBe(1);
    expect(await isAdmin(id)).toBe(true);
    refreshOk = false;
    wait(61 * MINUTE);
    expect(await isAdmin(id)).toBe(false);
  });

  it('连不上 ProfileHub 时，确认过的管理员最多再用一小时', async () => {
    const id = (await signIn(true, tokens())) as string;
    status = 503;
    wait(30 * MINUTE);
    expect(await isAdmin(id)).toBe(true);
    wait(31 * MINUTE);
    expect(await isAdmin(id)).toBe(false);
    status = 200;
    wait(MINUTE);
    expect(await isAdmin(id)).toBe(true);
  });

  it('不覆盖同时收到的停用时间', async () => {
    const id = (await signIn(true, tokens())) as string;
    await storage.revokeOAuthSessions('profilehub', `ext-${n}`, 123);
    wait(MINUTE + 1);
    codes = [];
    expect(await isAdmin(id)).toBe(false);
    expect((await storage.listOAuthAccountsForUser(id))[0].metadata).toEqual({ sessionsRevokedAt: 123 });
  });

  it('本站的超级管理员：填了角色后只认有密码的应急账号', async () => {
    const plain = (await createAccount({ roleIds: ['super_admin'] })).id;
    email = `e${n}@test.local`;
    const emergency = (await createAccount({ roleIds: ['super_admin'], passwordHash: 'h' })).id;
    expect([await isAdmin(plain), await isAdmin(emergency)]).toEqual([false, true]);
    h.role = undefined;
    expect(await isAdmin(plain)).toBe(true);
  });

  it('换了角色编码后，之前的结果不算数', async () => {
    const id = (await signIn(true, tokens())) as string;
    expect(await isAdmin(id)).toBe(true);
    h.role = 'chief';
    status = 503;
    expect(await isAdmin(id)).toBe(false);
    status = 200;
    codes = ['chief'];
    wait(MINUTE);
    expect(await isAdmin(id)).toBe(true);
  });

  it('认证设置读不出来时，应急管理员照样是管理员，其他人不会报错', async () => {
    const id = (await signIn(true, tokens())) as string;
    email = `e${++n}@test.local`;
    const emergency = (await createAccount({ roleIds: ['super_admin'], passwordHash: 'h' })).id;
    h.broken = true;
    expect([await isAdmin(id), await isAdmin(emergency)]).toEqual([false, true]);
    h.broken = false;
  });
});
