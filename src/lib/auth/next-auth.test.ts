import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: undefined as any,
  account: null as any,
  links: [] as unknown[],
  passkeys: [] as unknown[],
}));

vi.mock('next-auth', () => ({
  CredentialsSignin: class extends Error {},
  default: (build: unknown) => {
    h.config = build;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, delete: () => undefined }),
}));
vi.mock('./auth-settings', () => {
  const p = { enabled: true, clientId: 'id', clientSecret: 's', allowSignup: true, allowBind: true };
  return { getAuthSettings: async () => ({ registrationEnabled: true, providers: { github: p, google: p, gitlab: p, passkey: p } }) };
});
vi.mock('@/lib/webauthn/repo', () => ({ listCredentialsForUser: async () => h.passkeys }));
vi.mock('@/lib/security/rate-limit', () => ({}));
vi.mock('@/lib/webauthn/verify-login', () => ({ verifyPasskeyAssertionPayload: vi.fn() }));
vi.mock('@/lib/persistence', () => {
  const storage = {
    getUserByOAuthProvider: async () => null,
    getUserByEmail: async () => h.account,
    getOAuthAccount: async () => null,
    listOAuthAccountsForUser: async () => h.links,
    linkOAuthAccount: vi.fn(),
    getUser: async () => h.account,
    updateUser: vi.fn(),
  };
  return { storage, initializeRBAC: async () => undefined, getUserPermissions: async () => [] };
});

import './next-auth';

const signIn = async (verified: boolean, provider = 'google') =>
  (await h.config()).callbacks.signIn({
    user: {},
    account: { provider },
    profile: { sub: '1', id: 1, email: 'a@test.local', email_verified: verified },
  });

describe('第三方登录按邮箱匹配已有账号', () => {
  beforeEach(() => {
    h.account = { id: 'u', isActive: true, roleIds: [] };
    h.links = [];
    h.passkeys = [];
  });

  it.each(['google', 'github'])('管理员创建的账号可以用已验证的邮箱首次登录: %s', async (provider) => {
    expect(await signIn(true, provider)).toBe(true);
    expect(await signIn(false, provider)).toBe(false);
  });

  it('停用的账号不能登录', async () => {
    h.account.isActive = false;
    expect(await signIn(true)).toBe(false);
  });

  it('已有登录方式的账号不自动合并', async () => {
    h.account.passwordHash = 'x';
    expect(await signIn(true)).toBe(false);
    h.account.passwordHash = undefined;
    h.links = [{}];
    expect(await signIn(true)).toBe(false);
    h.links = [];
    h.passkeys = [{}];
    expect(await signIn(true)).toBe(false);
  });
});
