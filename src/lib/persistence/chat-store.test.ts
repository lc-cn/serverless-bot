import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-chat-'));
let store: ReturnType<typeof import('./chat-store').getChatStore>;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['a', 'b']) {
    await db.execute(
      "INSERT INTO bots (id, platform, name, enabled, config, created_at, updated_at) VALUES (?, 'telegram', 'n', 1, '{}', '', '')",
      [id],
    );
  }
  store = (await import('./chat-store')).getChatStore();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const append = (platform: string, botId: string, peerId: string, id: string, text: string) =>
  store.appendMessage({
    platform, botId, peerId, peerType: 'contact', cap: 10,
    message: { id, role: 'user', text, timestamp: 1 },
  });
const list = async (platform: string, botId: string, peerId: string) =>
  (await store.listMessages({ platform, botId, peerId, peerType: 'contact' })).map((m) => [m.id, m.text]);

it('不同会话的消息编号相同也都能保存，同一会话内重复的只存一次', async () => {
  await append('telegram', 'a', 'p1', '1', 'x');
  await append('telegram', 'a', 'p1', '1', 'again');
  await append('telegram', 'a', 'p2', '1', 'y');
  await append('telegram', 'b', 'p1', '1', 'z');
  expect(await list('telegram', 'a', 'p1')).toEqual([['1', 'x']]);
  expect(await list('telegram', 'a', 'p2')).toEqual([['1', 'y']]);
  expect(await list('telegram', 'b', 'p1')).toEqual([['1', 'z']]);
});

it('沙盒对话能读回自己的记录，用户之间不混用', async () => {
  await append('sandbox', 'sandbox_chat', 'alice', '1', 'hello');
  expect(await list('sandbox', 'sandbox_chat', 'alice')).toEqual([['1', 'hello']]);
  expect(await list('sandbox', 'sandbox_chat', 'bob')).toEqual([]);
});
