import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-account-'));
const state = vi.hoisted(() => ({ user: { id: '' } }));

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));

let data: typeof import('@/lib/persistence/data');
let db: typeof import('@/lib/data-layer').db;
let remove: (id: string, confirm: string) => Promise<number>;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  const { hashPassword } = await import('@/lib/auth/password-hash');
  const users = [
    ['root', 'super_admin', await hashPassword('password1')],
    ['alice', 'viewer', await hashPassword('password1')],
    ['oauth', 'viewer', null],
  ];
  for (const [id, role, hash] of users) {
    await db.execute(
      'INSERT INTO users (id, email, name, password_hash, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [id, `${id}@test.local`, `名字-${id}`, hash, '2026-01-01', '2026-01-01'],
    );
    await db.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, role]);
  }
  const { DELETE } = await import('@/app/api/account/route');
  remove = async (id, confirm) => {
    state.user = { id };
    const body = JSON.stringify({ confirm });
    return (await DELETE(new NextRequest('http://test.local/api/account', { method: 'DELETE', body }))).status;
  };
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('改密码要先输对现在的密码，没有密码的账号不能在这里设置', async () => {
  const { PUT } = await import('@/app/api/account/password/route');
  const { verifyPassword } = await import('@/lib/auth/password-hash');
  const change = async (id: string, current: string, next: string) => {
    state.user = { id };
    return (await PUT(new NextRequest('http://test.local/api', { method: 'PUT', body: JSON.stringify({ current, next }) }))).status;
  };
  expect(await change('alice', 'wrong', 'password2')).toBe(400);
  expect(await change('alice', 'password1', 'short')).toBe(400);
  expect(await change('oauth', 'x', 'password2')).toBe(400);
  expect(await change('nobody', 'password1', 'password2')).toBe(401);
  expect(await change('alice', 'password1', 'password2')).toBe(200);
  expect(await verifyPassword('password2', (await data.getPasswordHash('alice'))!)).toBe(true);
  expect(await change('alice', 'password2', 'password1')).toBe(200);
});

it('密码或名称不对时不删，唯一的超级管理员不能注销', async () => {
  // 旧密码已经不能登录，也不再用来确认
  expect(await remove('alice', 'password1')).toBe(400);
  expect(await remove('root', '名字-root')).toBe(400);
  expect(await remove('oauth', 'oauth')).toBe(400);
  expect(await remove('root', 'password1')).toBe(403);
  const hash = await data.getPasswordHash('root');
  await db.execute("UPDATE users SET password_hash = NULL WHERE id = 'root'");
  expect(await remove('root', '名字-root')).toBe(403);
  await db.execute("UPDATE users SET password_hash = ? WHERE id = 'root'", [hash]);
  expect(await remove('nobody', '')).toBe(401);
  expect(await data.getUser('alice')).not.toBeNull();
});

it('注销后机器人、聊天、资料和缓存都清掉，不影响别人', async () => {
  const { getChatStore } = await import('@/lib/persistence');
  const { appendEventLog, getEventLogs } = await import('@/lib/kv/kv-logs');
  const { getKvRedis } = await import('@/lib/data-layer');
  const { listDocuments, saveDocument } = await import('@/lib/bots/knowledge');
  for (const owner of ['alice', 'oauth']) {
    const botId = `${owner}-bot`;
    await data.saveBot({
      id: botId, platform: 'qq', name: botId, enabled: true, config: {}, ownerId: owner, createdAt: 1, updatedAt: 1,
    });
    const message = { id: `${owner}-m`, role: 'user' as const, text: '你好', timestamp: 1 };
    await getChatStore().appendMessage({ platform: 'qq', botId, peerType: 'contact', peerId: 'u', message, cap: 10 });
    await appendEventLog('qq', botId, { id: 'e', type: 'message', platform: 'qq', botId, timestamp: 1 });
    await saveDocument(botId, { name: '资料', content: '内容' });
    await data.saveJob({ id: `${owner}-job`, name: 'j', enabled: true, steps: [], ownerId: owner, createdAt: 1, updatedAt: 1 });
  }
  const left = async (owner: string) => {
    const [row] = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE bot_id = ?', [`${owner}-bot`]);
    return [
      (await data.getBots(owner)).length,
      Number(row.n),
      (await getKvRedis().lrange(`chat:messages:qq:${owner}-bot:contact:u`, 0, -1)).length,
      (await getEventLogs('qq', `${owner}-bot`)).length,
      (await listDocuments(`${owner}-bot`)).length,
      (await data.listJobsForUser(owner)).filter((j) => j.ownerId === owner).length,
    ];
  };

  expect(await left('alice')).toEqual([1, 1, 1, 1, 1, 1]);
  const kv = getKvRedis();
  await kv.rpush('chat:messages:sandbox:sandbox_chat:contact:alice', { text: '试一试' });
  // 缓存清理失败时不删机器人，可以再试一次
  const del = vi.spyOn(kv, 'del').mockRejectedValueOnce(new Error('down'));
  expect(await remove('alice', '名字-alice')).toBe(500);
  del.mockRestore();
  expect(await left('alice')).toEqual([1, 1, 1, 1, 1, 1]);
  expect(await remove('alice', '名字-alice')).toBe(200);
  expect(await kv.lrange('chat:messages:sandbox:sandbox_chat:contact:alice', 0, -1)).toEqual([]);
  await expect(
    data.saveLlmVendorProfile('alice', { vendorKind: 'openai', name: 'n', apiBaseUrl: 'https://llm.test', apiKey: 'k' }),
  ).rejects.toThrow('Account not found');
  expect(await data.getUser('alice')).toBeNull();
  expect(await left('alice')).toEqual([0, 0, 0, 0, 0, 0]);
  expect(await left('oauth')).toEqual([1, 1, 1, 1, 1, 1]);
  // 没有密码的账号输入名称确认
  expect(await remove('oauth', '名字-oauth')).toBe(200);
  expect(await left('oauth')).toEqual([0, 0, 0, 0, 0, 0]);
});
