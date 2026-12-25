import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 上传回复里的图片，保存到回复里，再由聊天平台取走 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-images-'));
const session = vi.hoisted(() => ({ id: 'alice' }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/security/rate-limit', async (original) => ({ ...(await original<typeof import('@/lib/security/rate-limit')>()), allowImageUpload: async () => true }));

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let db: typeof import('@/lib/data-layer').db;
let upload: (data: Uint8Array, bot?: string) => Promise<{ status: number; body: any }>;
let read: (id: string) => Promise<Response>;
let replies: typeof import('@/app/api/bots/[bot_id]/replies/route');
let list: () => Promise<any[]>;
let sandbox: typeof import('@/lib/sandbox/run-chat-pipeline').runSandboxChatPipeline;
const shop = () => ({ params: Promise.resolve({ bot_id: 'shop' }) });
const post = (body: object) => replies.POST(new NextRequest('http://t/api', { method: 'POST', body: JSON.stringify(body) }), shop());

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  await (await import('@/lib/database/sql-migrate')).runSqliteMigrations(db);
  const data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  await data.saveBot({ id: 'shop', platform: 'telegram', name: 'shop', enabled: true, ownerId: 'alice', config: {}, createdAt: 1, updatedAt: 1 } as BotConfig);
  const route = await import('@/app/api/bots/[bot_id]/reply-images/route');
  upload = async (body, bot = 'shop') => {
    const res = await route.POST(new NextRequest('http://t/api', { method: 'POST', body: body as BodyInit }), { params: Promise.resolve({ bot_id: bot }) });
    return { status: res.status, body: await res.json() };
  };
  const image = await import('@/app/api/reply-images/[id]/route');
  read = (id) => image.GET(new Request('http://t'), { params: Promise.resolve({ id }) });
  replies = await import('@/app/api/bots/[bot_id]/replies/route');
  const { listAutoReplies } = await import('@/lib/bots/auto-reply');
  list = async () => listAutoReplies((await data.getBot('shop'))!);
  sandbox = (await import('@/lib/sandbox/run-chat-pipeline')).runSandboxChatPipeline;
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('只收 JPEG，只能给自己的机器人传；不用登录就能取到', async () => {
  expect((await upload(new TextEncoder().encode('<svg onload=alert(1)>'))).status).toBe(400);
  expect((await upload(new Uint8Array(600 * 1024).fill(0xff))).status).toBe(400);
  session.id = 'bob';
  expect((await upload(JPEG)).status).toBeGreaterThanOrEqual(403);
  session.id = 'alice';
  const { body } = await upload(JPEG);
  const res = await read(body.id);
  expect(res.headers.get('content-type')).toBe('image/jpeg');
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
  expect((await read('x')).status).toBe(404);
  expect((await read(`${'0'.repeat(32)}.jpg`)).status).toBe(404);
});

it('存进回复，试一试能看到；只有图片也行，什么都没有不行', async () => {
  const image = (await upload(JPEG)).body.id;
  const buttons = [{ text: '营业时间' }, { text: '官网', url: 'https://shop.test' }];
  expect((await post({ words: ['菜单'], reply: { kind: 'text', texts: ['看这里'], extras: { image, buttons } } })).status).toBe(200);
  expect((await post({ words: ['图'], reply: { kind: 'text', texts: [''], extras: { image } } })).status).toBe(200);
  expect((await post({ words: ['空'], reply: { kind: 'text', texts: [''], extras: { buttons } } })).status).toBe(400);
  expect((await list()).map((r) => [r.kind, r.words, r.texts, r.extras])).toEqual(
    expect.arrayContaining([
      ['text', ['菜单'], ['看这里'], { image, buttons }],
      ['text', ['图'], [''], { image }],
    ]),
  );
  const said = async (text: string) => {
    return (await sandbox({ text, userId: 'alice', botId: 'shop' })).outbound.map(({ text, image, buttons }) => ({ text, image, buttons }));
  };
  expect(await said('菜单')).toEqual([{ text: '看这里', image: `https://bot.test/api/reply-images/${image}`, buttons }]);
});

it('满了先清掉一天前没用到的，正在用的留着', async () => {
  const used = (await list()).find((r) => r.words[0] === '菜单').extras.image;
  for (let i = Number((await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM reply_images'))!.n); i < 30; i++) expect((await upload(JPEG)).status).toBe(200);
  expect((await upload(JPEG)).status).toBe(409);
  await db.execute('UPDATE reply_images SET created_at = 1', []);
  expect((await upload(JPEG)).status).toBe(200);
  expect((await db.query<{ id: string }>('SELECT id FROM reply_images')).length).toBe(2);
  expect((await read(used)).status).toBe(200);
});
