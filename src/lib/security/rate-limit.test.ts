import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getKvRedis, resetKvForTests } from '@/lib/kv/kv-runtime';
import { allowPasswordLogin } from './rate-limit';

const from = (ip: string) => new Headers({ 'x-real-ip': ip, 'x-forwarded-for': `${Math.random()}` });
const tries = async (n: number, headers: () => Headers, account: (i: number) => string) => {
  const results = await Promise.all(Array.from({ length: n }, (_, i) => allowPasswordLogin(headers(), account(i))));
  return results.filter(Boolean).length;
};

beforeEach(() => {
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('VERCEL', '1');
  resetKvForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetKvForTests();
});

it('同一账号同一 IP 并发尝试也只放行 10 次，其他 IP 不受影响', async () => {
  expect(await tries(30, () => from('1.1.1.1'), () => 'Admin')).toBe(10);
  expect(await allowPasswordLogin(from('1.1.1.1'), ' admin ')).toBe(false);
  expect(await allowPasswordLogin(from('2.2.2.2'), 'admin')).toBe(true);
});

it('同一 IP 换着账号试也会被拦下', async () => {
  expect(await tries(80, () => from('1.1.1.1'), (i) => `user${i}`)).toBe(60);
});

it('自建部署不相信请求头里的 IP', async () => {
  vi.stubEnv('VERCEL', '');
  let i = 0;
  expect(await tries(20, () => from(`1.1.1.${i++}`), () => 'admin')).toBe(10);
});

it('自建部署可以指定由反向代理写入的请求头', async () => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_CLIENT_IP_HEADER', 'X-Real-IP');
  expect(await tries(80, () => from('1.1.1.1'), (i) => `user${i}`)).toBe(60);
  expect(await allowPasswordLogin(from('2.2.2.2'), 'user1')).toBe(true);
});

it('计数出错时放行', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(getKvRedis(), 'incr').mockRejectedValue(new Error('down'));
  expect(await allowPasswordLogin(from('1.1.1.1'), 'admin')).toBe(true);
});
