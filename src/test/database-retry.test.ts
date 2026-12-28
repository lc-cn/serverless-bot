import { beforeEach, expect, it, vi } from 'vitest';

/** 远端数据库短暂断线时，读取再试一次，写入不重做 */

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@libsql/client', () => ({ createClient: () => ({ execute: h.execute }) }));
vi.mock('@/lib/database/ensure-owner-schema', () => ({ ensureOwnerColumnsLibsql: async () => {} }));

process.env.DATABASE_ENGINE = 'libsql';
process.env.TURSO_DATABASE_URL = 'libsql://x.example';
process.env.TURSO_AUTH_TOKEN = 't';
const { db } = await import('@/lib/database/db');

const dropped = () => new TypeError('fetch failed', { cause: Object.assign(new Error('read'), { code: 'ECONNRESET' }) });
const rows = { rows: [{ ok: 1 }], rowsAffected: 1 };

beforeEach(() => {
  h.execute.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('读取时断线，再试一次就好', async () => {
  h.execute.mockRejectedValueOnce(dropped()).mockResolvedValue(rows);
  expect(await db.queryOne('SELECT 1 AS ok')).toEqual({ ok: 1 });
  expect(h.execute).toHaveBeenCalledTimes(2);
  expect(console.error).not.toHaveBeenCalled();
});

it('一直连不上时照常报错，只多试一次', async () => {
  h.execute.mockRejectedValue(dropped());
  await expect(db.query('SELECT 1')).rejects.toThrow('fetch failed');
  expect(h.execute).toHaveBeenCalledTimes(2);
});

it('语句本身有错时不重试', async () => {
  h.execute.mockRejectedValue(Object.assign(new Error('no such table: x'), { code: 'SQLITE_ERROR' }));
  await expect(db.query('SELECT * FROM x')).rejects.toThrow('no such table');
  expect(h.execute).toHaveBeenCalledTimes(1);
});

it('写入可能已经生效，断线时不重做', async () => {
  h.execute.mockRejectedValue(dropped());
  await expect(db.execute('UPDATE x SET a = a + 1')).rejects.toThrow('fetch failed');
  await expect(db.query('INSERT INTO x VALUES (1) RETURNING id')).rejects.toThrow('fetch failed');
  expect(h.execute).toHaveBeenCalledTimes(2);
});
