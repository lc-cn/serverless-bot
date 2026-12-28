import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 会话有变化时马上告诉客服页面和访客的窗口 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-live-'));
const session = { id: 'alice' };
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

let console_: typeof import('@/app/api/chat/live/route').GET;
let visitor: typeof import('@/app/api/webchat/[bot_id]/live/route').GET;
let web: typeof import('@/lib/webchat/messages');
let newVisitor: typeof import('@/lib/webchat/visitor').newVisitor;
let visitorOf: typeof import('@/lib/webchat/visitor').visitorOf;
let waiting: typeof import('@/lib/chat/waiting');

const opened: AbortController[] = [];
const watch = (res: Response) => {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  /** 下一次收到的内容，等一小会儿没有就是空的 */
  return () => Promise.race([reader.read().then((x) => (x.done ? 'closed' : x.value)), new Promise<string>((resolve) => setTimeout(() => resolve(''), 80))]);
};
const openConsole = (bot = 'shop') => {
  const abort = new AbortController();
  opened.push(abort);
  return console_(new NextRequest(`http://x/api/chat/live?bot_id=${bot}`, { signal: abort.signal }));
};
const openVisitor = (token: string, abort = new AbortController()) => {
  opened.push(abort);
  return visitor(new NextRequest('http://x/api/webchat/shop/live', { signal: abort.signal, headers: { Authorization: `Bearer ${token}` } }), { params: Promise.resolve({ bot_id: 'shop' }) });
};

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('LONG_RUNNING', '1');
  const { db } = await import('@/lib/data-layer');
  await (await import('@/lib/database/sql-migrate')).runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  await (await import('@/lib/persistence/data')).saveBot({ id: 'shop', platform: 'web', name: 'shop', enabled: true, ownerId: 'alice', config: {}, createdAt: 1, updatedAt: 1 } as BotConfig);
  console_ = (await import('@/app/api/chat/live/route')).GET;
  visitor = (await import('@/app/api/webchat/[bot_id]/live/route')).GET;
  web = await import('@/lib/webchat/messages');
  ({ newVisitor, visitorOf } = await import('@/lib/webchat/visitor'));
  waiting = await import('@/lib/chat/waiting');
});
afterEach(() => {
  session.id = 'alice';
  vi.stubEnv('LONG_RUNNING', '1');
  for (const abort of opened.splice(0)) abort.abort();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('客服页面马上知道是哪个会话变了', async () => {
  const next = watch(await openConsole());
  expect(await next()).toBe(':\n\n');
  await web.saveWebReply('shop', 'w1', [{ type: 'text', data: { text: '你好' } }], 'bot');
  expect(await next()).toBe('data: contact:w1\n\n');
  await waiting.markWaiting('shop', { peerType: 'contact', peerId: 'w2' }, 'human');
  expect(await next()).toBe('data: contact:w2\n\n');
  // 没有东西可清时不打扰
  await waiting.clearWaiting('shop', { peerType: 'contact', peerId: 'w3' }, 'failed');
  expect(await next()).toBe('');
});

it('访客只知道自己的会话变了，也不会看到编号', async () => {
  const token = newVisitor('shop');
  const next = watch(await openVisitor(token));
  await next();
  await web.saveWebReply('shop', 'someone-else', [{ type: 'text', data: { text: '别人的' } }], 'bot');
  expect(await next()).toBe('');
});

it('访客自己的会话变了会收到', async () => {
  const token = newVisitor('shop');
  const next = watch(await openVisitor(token));
  await next();
  await web.saveWebReply('shop', visitorOf('shop', token)!, [{ type: 'text', data: { text: '你好' } }], 'person');
  expect(await next()).toBe('data: 1\n\n');
});

it('不是自己的机器人、没有凭证的都连不上', async () => {
  session.id = 'bob';
  expect((await openConsole()).status).toBe(403);
  expect((await openVisitor('w000000000000000000000000.bad')).status).toBe(401);
});

it('一个访客开太多时让它自己来取；断开后空出来', async () => {
  const token = newVisitor('shop');
  const first = new AbortController();
  expect((await openVisitor(token, first)).status).toBe(200);
  expect((await openVisitor(token)).status).toBe(200);
  expect((await openVisitor(token)).status).toBe(200);
  expect((await openVisitor(token)).status).toBe(204);
  first.abort();
  expect((await openVisitor(token)).status).toBe(200);
});

it('不是一直运行的部署不保持连接', async () => {
  vi.stubEnv('LONG_RUNNING', '');
  expect((await openConsole()).status).toBe(204);
});
