import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createClient } from '@libsql/client';
import { expect, it } from 'vitest';
import { keepConnectedFetch } from './keep-connected';

it('libSQL 客户端能用，前后几次查询共用一条连接，同时查询的连接数有上限', async () => {
  let sockets = 0;
  const seen: { auth?: string; path?: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, path: req.url });
      if (req.method === 'GET') return void res.writeHead(404).end();
      const results = JSON.parse(body).requests.map((r: { type: string }) => ({
        type: 'ok',
        response: r.type === 'close' ? { type: 'close' } : { type: r.type, result: { cols: [{ name: 'ok' }], rows: [[{ type: 'integer', value: '1' }]], affected_row_count: 0, last_insert_rowid: null } },
      }));
      setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ baton: null, base_url: null, results })), 10);
    });
  });
  server.on('connection', () => sockets++);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = createClient({ url, authToken: 'secret', fetch: keepConnectedFetch() });
    for (let i = 0; i < 6; i++) expect((await client.execute('SELECT 1 AS ok')).rows[0]!.ok).toBe(1);
    // 开头查版本的那次可能单独占一条
    expect(sockets).toBeLessThanOrEqual(2);
    expect(seen.at(-1)!.auth).toBe('Bearer secret');
    await Promise.all(Array.from({ length: 30 }, () => client.execute('SELECT 1 AS ok')));
    expect(sockets).toBeLessThanOrEqual(12);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
