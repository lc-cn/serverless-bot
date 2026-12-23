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
      providers: { github: p, google: p, gitlab: { ...p, baseUrl: h.gitlabUrl }, profilehub: { ...p, baseUrl: 'https://id.example.com' }, passkey: p },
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
