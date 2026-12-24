import { NextRequest } from 'next/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** 用真实数据库：User 对象不带密码哈希，模拟的账号测不出真实判断 */

const h = vi.hoisted(() => ({ config: undefined as any, gitlabUrl: '', link: '', sessionUser: '' }));

vi.mock('next-auth', () => ({
  CredentialsSignin: class extends Error {},
  default: (build: unknown) => {
    h.config = build;
    return { handlers: {}, auth: async () => ({ user: { id: h.sessionUser } }), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (h.link ? { value: h.link } : undefined), delete: () => undefined }),
}));
vi.mock('./auth-settings', () => {
  const p = { enabled: true, clientId: 'id', clientSecret: 's', allowSignup: true, allowBind: true };
  return {
    getAuthSettings: async () => ({
      registrationEnabled: true,
      providers: { github: p, google: p, gitlab: { ...p, baseUrl: h.gitlabUrl }, profilehub: { ...p, clientId: 'cid', baseUrl: 'https://id.example.com' }, passkey: p },
    }),
  };
});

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
  storage.createUser({ name: 'u', email, roleIds: ['admin'], isActive: true, ...extra });

const signIn = async (verified = true, provider = 'google') => {
  const user: { id?: string; email?: string } = { email };
  const ok = await (await h.config()).callbacks.signIn({
    user,
    account: { provider },
    profile: {
      sub: `ext-${n}`,
      id: n,
      email,
      email_verified: verified,
      confirmed_at: verified ? '2026-01-01' : null,
    },
  });
  lastUser = user;
  return ok ? user.id : false;
};

describe('第三方登录按邮箱匹配已有账号', () => {
  beforeEach(() => {
    email = `u${++n}@test.local`;
    h.gitlabUrl = '';
  });

  it.each(['google', 'github', 'gitlab'])('管理员创建的账号可以首次登录: %s', async (provider) => {
    const { id } = await createAccount();
    expect(await signIn(false, provider)).toBe(false);
    expect(await signIn(true, provider)).toBe(id);
    expect(await signIn(true, provider)).toBe(id);
  });

  it('有密码的账号不合并', async () => {
    const { id } = await createAccount({ passwordHash: 'hash' });
    expect(await signIn()).toBe(false);
    expect(await storage.listOAuthAccountsForUser(id)).toEqual([]);
  });

  it('绑定过其他第三方账号或 Passkey 的账号不合并', async () => {
    await createAccount({ oauthLinks: [{ provider: 'github', providerAccountId: `other-${n}` }] });
    expect(await signIn()).toBe(false);

    email = `u${++n}@test.local`;
    const { id } = await createAccount();
    await db.execute(
      `INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key, counter, created_at)
       VALUES (?, ?, ?, 'k', 0, '2026-01-01')`,
      [`c${n}`, id, `c${n}`]
    );
    expect(await signIn()).toBe(false);
  });

  it('登录过又移除了全部登录方式的账号不合并', async () => {
    const { id } = await createAccount();
    await storage.updateUser(id, { lastLoginAt: new Date().toISOString() });
    expect(await signIn()).toBe(false);
  });

  it('停用的账号不能登录，自建 GitLab 的邮箱不作为依据', async () => {
    await createAccount({ isActive: false });
    expect(await signIn()).toBe(false);

    email = `u${++n}@test.local`;
    await createAccount();
    h.gitlabUrl = 'https://git.example.com';
    expect(await signIn(true, 'gitlab')).toBe(false);
  });
});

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
    const id = await signIn(true, 'profilehub');
    expect(id).toBeTruthy();
    email = `changed${n}@test.local`;
    expect(await signIn(true, 'profilehub')).toBe(id);
  });

  it('不按邮箱匹配已有账号，也不新建重复账号', async () => {
    const { id } = await createAccount();
    expect(await signIn(true, 'profilehub')).toBe(false);
    expect(await storage.listOAuthAccountsForUser(id)).toEqual([]);
  });

  it('没验证过的邮箱不保存，也不占用别人的邮箱', async () => {
    const { id } = await createAccount();
    const created = await signIn(false, 'profilehub');
    expect(created).toBeTruthy();
    expect(created).not.toBe(id);
    expect((await storage.getUser(created as string))?.email).toBeFalsy();
    expect(lastUser.email).toBeNull();
  });

  it('只绑定到当前登录的账号', async () => {
    const { signOAuthLink } = await import('./oauth-link-cookie');
    const { id } = await createAccount({ passwordHash: 'hash' });
    h.link = signOAuthLink('profilehub', id);
    h.sessionUser = 'someone-else';
    expect(await signIn(true, 'profilehub')).toBe(false);
    h.sessionUser = id;
    expect(await signIn(true, 'profilehub')).toBe(id);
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
    const id = (await signIn(true, 'profilehub')) as string;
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
    const id = (await signIn(true, 'profilehub')) as string;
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
    expect((await jwt('google')).signedInAt).toBeGreaterThan(123);
  });

  it('登录时记下时间', async () => {
    const { callbacks } = await h.config();
    const token = await callbacks.jwt({ token: {}, user: { id: 'x' } });
    expect(token.signedInAt).toBeGreaterThanOrEqual(now() - 1);
  });

  it('不合格的令牌返回 400，不影响会话', async () => {
    email = `u${++n}@test.local`;
    const id = (await signIn(true, 'profilehub')) as string;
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
    const id = (await signIn(true, 'profilehub')) as string;
    expect(await notify(await sign(`ext-${n}`, { toe: now() + 9999 }))).toBe(200);
    expect(await isAlive(id, now() + 2)).toBe(true);
  });
});
