import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigCachedDb } from './config-cache';

const BOT = 'SELECT * FROM bots WHERE id = ?';
let name = '甜心';
let connected = true;
const inner = {
  query: vi.fn(async (): Promise<any[]> => (connected ? [{ id: 'b', name }] : [])),
  queryOne: vi.fn(async (): Promise<any> => ({ id: 'x' })),
  execute: vi.fn(async () => ({ changes: 1 })),
  connected: () => connected,
};
let db: ConfigCachedDb;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  name = '甜心';
  connected = true;
  db = new ConfigCachedDb(inner as any);
});
afterEach(() => vi.useRealTimers());

describe('把设置记在内存里', () => {
  it('同样的设置只读一次，拿到的结果各改各的', async () => {
    const first = await db.queryOne(BOT, ['b']);
    first.name = '改坏了';
    expect((await db.queryOne(BOT, ['b'])).name).toBe('甜心');
    await db.query(BOT, ['c']);
    expect(inner.query).toHaveBeenCalledTimes(2);
  });

  it('改了设置马上读到新的，写消息不影响', async () => {
    await db.queryOne(BOT, ['b']);
    await db.execute('INSERT INTO messages (id) VALUES (?)', ['m']);
    await db.queryOne(BOT, ['b']);
    expect(inner.query).toHaveBeenCalledTimes(1);
    name = '新名字';
    await db.execute('UPDATE bots SET name = ? WHERE id = ?', ['新名字', 'b']);
    expect((await db.queryOne(BOT, ['b'])).name).toBe('新名字');
  });

  it.each(['REPLACE INTO bot_settings (bot_id) VALUES (?)', 'DELETE FROM users WHERE id = ?', 'ALTER TABLE x ADD y TEXT', 'delete from `flows` where id = ?'])(
    '会影响设置的写入都清掉：%s',
    async (sql) => {
      await db.queryOne(BOT, ['b']);
      await db.execute(sql, ['x']);
      await db.queryOne(BOT, ['b']);
      expect(inner.query).toHaveBeenCalledTimes(2);
    },
  );

  it('读到一半设置被改了，读到的旧内容不记', async () => {
    let done!: (rows: any[]) => void;
    inner.query.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
    const old = db.queryOne(BOT, ['b']);
    await db.execute('UPDATE bots SET name = ?', ['新名字']);
    name = '新名字';
    done([{ id: 'b', name: '甜心' }]);
    await old;
    expect((await db.queryOne(BOT, ['b'])).name).toBe('新名字');
  });

  it('写入失败或没改到也清掉，重试时读到的是新的', async () => {
    await db.queryOne(BOT, ['b']);
    inner.execute.mockRejectedValueOnce(new Error('x'));
    await expect(db.execute('UPDATE bots SET name = ?', ['y'])).rejects.toThrow();
    await db.queryOne(BOT, ['b']);
    expect(inner.query).toHaveBeenCalledTimes(2);
  });

  it('权限、聊天内容和混着读的查询每次都读数据库', async () => {
    for (const sql of [
      'SELECT user_id FROM bot_members WHERE bot_id = ?',
      'SELECT * FROM messages WHERE bot_id = ?',
      'SELECT b.id FROM bots b JOIN bot_members m ON m.bot_id = b.id WHERE m.user_id = ?',
      'SELECT id FROM bots b, bot_members m WHERE m.user_id = ?',
      'SELECT id FROM bots WHERE id IN (SELECT bot_id FROM bot_members WHERE user_id = ?)',
    ]) {
      inner.query.mockClear();
      await db.query(sql, ['x']);
      await db.query(sql, ['x']);
      expect(inner.query, sql).toHaveBeenCalledTimes(2);
    }
  });

  it('过一阵先用原来的，后台更新；更新失败继续用', async () => {
    await db.queryOne(BOT, ['b']);
    name = '直接改库';
    vi.advanceTimersByTime(3_600_000);
    expect((await db.queryOne(BOT, ['b'])).name).toBe('甜心');
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await db.queryOne(BOT, ['b'])).name).toBe('直接改库');
    vi.advanceTimersByTime(3_600_000);
    inner.query.mockRejectedValueOnce(new Error('断开'));
    expect((await db.queryOne(BOT, ['b'])).name).toBe('直接改库');
    await vi.advanceTimersByTimeAsync(2_000);
  });

  it('同时读同一项只读一次；读了几秒还没回来就重新读', async () => {
    let done!: (rows: any[]) => void;
    inner.query.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
    const slow = db.query(BOT, ['b']);
    void db.query(BOT, ['b']);
    expect(inner.query).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_000);
    expect((await db.queryOne(BOT, ['b'])).name).toBe('甜心');
    // 先读的后回来，不能盖掉新的
    done([{ id: 'b', name: '旧的' }]);
    await slow;
    expect((await db.queryOne(BOT, ['b'])).name).toBe('甜心');
  });

  it('没连上数据库时的空结果不记', async () => {
    connected = false;
    expect(await db.queryOne(BOT, ['b'])).toBeNull();
    connected = true;
    expect((await db.queryOne(BOT, ['b'])).name).toBe('甜心');
  });

  it('太大的内容不记，总量有上限', async () => {
    inner.query.mockResolvedValue([{ content: 'x'.repeat(1_100_000) }]);
    await db.query(BOT, ['big']);
    await db.query(BOT, ['big']);
    expect(inner.query).toHaveBeenCalledTimes(2);
    inner.query.mockResolvedValue([{ content: 'x'.repeat(900_000) }]);
    for (let i = 0; i < 20; i++) await db.query(BOT, [i]);
    expect((db as any).chars).toBeLessThanOrEqual(4_000_000);
  });
});
