import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getKvRedis } from './kv-runtime';

const JOB = '{"v":2,"platform":"telegram"}';
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      const encode = (cmd: string[]) => {
        const v = Buffer.from(JOB).toString('base64');
        return { result: cmd[0] === 'lpop' || cmd[0] === 'get' ? v : [v] };
      };
      const parsed = JSON.parse(body) as string[] | string[][];
      res.end(JSON.stringify(Array.isArray(parsed[0]) ? (parsed as string[][]).map(encode) : encode(parsed as string[])));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  vi.stubEnv('KV_BACKEND', '');
  vi.stubEnv('KV_REST_API_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv('KV_REST_API_TOKEN', 't');
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

it('Redis REST：队列内容按原字符串取出，缓存按 JSON 还原', async () => {
  const kv = getKvRedis();
  expect(await kv.lpop('q')).toBe(JOB);
  expect(await kv.zrangeByScore('z', '-inf', '+inf', { offset: 0, count: 1 })).toEqual([JOB]);
  expect(await kv.lrange('l', 0, -1)).toEqual([JSON.parse(JOB)]);
  expect(await kv.get('k')).toEqual(JSON.parse(JOB));
});
