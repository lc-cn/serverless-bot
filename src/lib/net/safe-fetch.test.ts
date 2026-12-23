import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertAllowedUrl, isPublicAddress, publicOnlyLookup, safeFetch } from './safe-fetch';

afterEach(() => vi.unstubAllEnvs());

describe('地址检查', () => {
  it.each([
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1',
    '192.168.1.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1',
    '::ffff:8.8.8.8', '64:ff9b::7f00:1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'ff02::1',
    '2001:db8::1', '2002:7f00:1::', 'not-an-ip',
  ])('拒绝 %s', (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(['1.1.1.1', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111'])('放行 %s', (ip) =>
    expect(isPublicAddress(ip)).toBe(true)
  );

  it.each([
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]:80/',
    'http://[::ffff:7f00:1]/', 'file:///etc/hosts', 'ftp://example.com/', '不是地址',
  ])('拒绝 URL %s', (url) => expect(() => assertAllowedUrl(url)).toThrow());

  it('域名解析到本机时拒绝连接', async () => {
    const error = await new Promise((resolve) =>
      publicOnlyLookup('localhost', { all: true }, (err) => resolve(err))
    );
    expect(error).toMatchObject({ name: 'BlockedAddressError' });
    await expect(safeFetch('http://localhost:8080/')).rejects.toMatchObject({
      name: 'BlockedAddressError',
    });
  });
});

describe('跳转', () => {
  const seen: Array<{ url?: string; method?: string; headers: Record<string, unknown> }> = [];
  let target: Server;
  let origin: Server;
  const base = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

  beforeAll(async () => {
    target = createServer((req, res) => {
      seen.push({ url: req.url, method: req.method, headers: req.headers });
      res.end('done');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    origin = createServer((req, res) => {
      const status = Number(req.url?.slice(1)) || 302;
      const location = req.url === '/308' ? '/loop' : `${base(target)}/end`;
      res.writeHead(req.url === '/loop' ? 302 : status, {
        location: req.url === '/loop' ? '/loop' : location,
      });
      res.end();
    });
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r));
  });
  afterAll(() => {
    target.close();
    origin.close();
  });

  it('ALLOW_PRIVATE_NETWORK=true 时可以访问本机，跨站跳转不带凭据', async () => {
    vi.stubEnv('ALLOW_PRIVATE_NETWORK', 'true');
    const res = await safeFetch(`${base(origin)}/302`, {
      method: 'POST',
      headers: { authorization: 'Bearer x', 'x-api-key': 'y', accept: 'text/plain' },
      body: '{}',
    });
    expect(await res.text()).toBe('done');
    expect(seen.at(-1)).toMatchObject({ url: '/end', method: 'GET' });
    expect(seen.at(-1)?.headers).not.toHaveProperty('authorization');
    expect(seen.at(-1)?.headers).not.toHaveProperty('x-api-key');
    expect(seen.at(-1)?.headers.accept).toBe('text/plain');
  });

  it('跳转次数有上限', async () => {
    vi.stubEnv('ALLOW_PRIVATE_NETWORK', 'true');
    await expect(safeFetch(`${base(origin)}/308`)).rejects.toThrow('跳转次数过多');
  });
});
