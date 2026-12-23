import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_COOKIE_MAX_AGE, signLinkCookie, verifyLinkCookie } from './oauth-link-cookie';

describe('账号绑定 Cookie', () => {
  beforeEach(() => vi.stubEnv('NEXTAUTH_SECRET', 'test-secret'));

  it('只接受本平台签发、未过期、未改动的值', () => {
    const now = Date.now();
    const value = signLinkCookie('github', 'user-1', now);
    expect(verifyLinkCookie('github', value, now)).toBe('user-1');
    expect(verifyLinkCookie('google', value, now)).toBeNull();
    expect(verifyLinkCookie('github', value, now + (LINK_COOKIE_MAX_AGE + 1) * 1000)).toBeNull();

    const parts = value.split('.');
    parts[3] = Buffer.from('user-2').toString('base64url');
    expect(verifyLinkCookie('github', parts.join('.'), now)).toBeNull();
    expect(verifyLinkCookie('github', 'user-1', now)).toBeNull();
    expect(verifyLinkCookie('github', undefined, now)).toBeNull();
  });
});
