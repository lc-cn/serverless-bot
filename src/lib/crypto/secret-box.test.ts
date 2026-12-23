import { createCipheriv, scryptSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptAgentApiKey, encryptAgentApiKey } from './agent-key-crypto';
import { openJson, openString, sealJson, sealString } from './secret-box';

const K1 = '11'.repeat(32);
const K2 = '22'.repeat(32);

beforeEach(() => {
  for (const k of ['CREDENTIALS_ENCRYPTION_KEY', 'CREDENTIALS_ENCRYPTION_KEY_PREVIOUS', 'AGENTS_ENCRYPTION_KEY', 'NEXTAUTH_SECRET', 'NEXTAUTH_SECRET_PREVIOUS']) {
    vi.stubEnv(k, '');
  }
});
afterEach(() => vi.unstubAllEnvs());

describe('secret-box', () => {
  it('加密后不含原文，能还原', () => {
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K1);
    const stored = sealJson({ token: 'TOKEN_VALUE' }, 'bots:a');
    expect(stored).not.toContain('TOKEN_VALUE');
    expect(openJson(stored, 'bots:a')).toEqual({ token: 'TOKEN_VALUE' });
  });

  it('旧的明文数据照常读取', () => {
    expect(openJson('{"token":"t"}', 'bots:a')).toEqual({ token: 't' });
    expect(openJson(null, 'bots:a')).toEqual({});
    expect(openString('plain', 'x')).toBe('plain');
  });

  it('密文挪到别的记录、被改动或密钥不对时拒绝', () => {
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K1);
    const s = sealString('v', 'bots:a');
    expect(() => openString(s, 'bots:b')).toThrow('解密失败');
    expect(() => openString(`${s.slice(0, -4)}AAAA`, 'bots:a')).toThrow('解密失败');
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K2);
    expect(() => openString(s, 'bots:a')).toThrow('解密失败');
  });

  it('更换 NEXTAUTH_SECRET 后，凭旧值仍能读出旧的 API Key', () => {
    vi.stubEnv('NEXTAUTH_SECRET', 'old-session-secret');
    const stored = encryptAgentApiKey('KEY_VALUE');
    vi.stubEnv('NEXTAUTH_SECRET', 'new-session-secret');
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K1);
    expect(() => decryptAgentApiKey(stored)).toThrow('解密失败');
    vi.stubEnv('NEXTAUTH_SECRET_PREVIOUS', 'old-session-secret');
    expect(decryptAgentApiKey(stored)).toBe('KEY_VALUE');
  });

  it('更换密钥后旧数据仍可读', () => {
    vi.stubEnv('NEXTAUTH_SECRET', 'old-session-secret');
    const byAuthSecret = sealString('a', 'c');
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K1);
    const byK1 = sealString('b', 'c');
    expect(openString(byAuthSecret, 'c')).toBe('a');
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K2);
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY_PREVIOUS', K1);
    expect(openString(byK1, 'c')).toBe('b');
  });

  it('没有任何密钥时拒绝保存', () => {
    expect(() => sealString('v', 'c')).toThrow('缺少加密密钥');
  });

  it('兼容此前保存的 LLM API Key', () => {
    const iv = Buffer.alloc(12, 7);
    const c = createCipheriv('aes-256-gcm', scryptSync('auth-secret', 'llm-agents-fallback', 32), iv);
    const data = Buffer.concat([c.update('sk-old', 'utf8'), c.final()]);
    const old = `agk1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url')}`;
    vi.stubEnv('NEXTAUTH_SECRET', 'auth-secret');
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', K1);
    expect(decryptAgentApiKey(old)).toBe('sk-old');
    expect(decryptAgentApiKey(encryptAgentApiKey('sk-new'))).toBe('sk-new');
  });
});
