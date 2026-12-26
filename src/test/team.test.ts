import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { pageAfterSignIn } from '@/lib/auth/after-sign-in';

/** 请同事一起接待：同事只能看会话、回客人，别的都碰不到 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-team-'));
const state = vi.hoisted(() => ({ user: { id: 'owner', permissions: [] as string[] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

/** 普通用户的权限：能建、能改自己的机器人 */
const PERMISSIONS = ['bots:read', 'bots:create', 'bots:update', 'bots:delete'];
const as = (id: string) => {
  state.user = { id, permissions: PERMISSIONS };
};
const BOT = 'shop-bot';
const peer = { peerType: 'contact' as const, peerId: '9' };
const chat = { bot_id: BOT, peer_id: '9', peer_type: 'contact' };
const request = (method: string, body?: unknown, query = '') =>
  new NextRequest(`http://localhost/api/x${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const params = { params: Promise.resolve({ bot_id: BOT }) };
let members: typeof import('@/lib/bots/members');
let db: typeof import('@/lib/data-layer').db;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['owner', 'mate', 'other', 'stranger']) {
    await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', '${id}', 1, '2026-01-01', '2026-01-01')`);
  }
  const { saveBot } = await import('@/lib/persistence/data');
  for (const [id, ownerId] of [[BOT, 'owner'], ['x-bot', 'stranger']]) {
    await saveBot({ id, name: id, platform: 'telegram', enabled: true, config: { token: 'secret-token' }, ownerId, createdAt: 1, updatedAt: 1 });
  }
  await db.execute("INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES ('m1', 'telegram', ?, '9', 'contact', 'user', '在吗', '2026-12-20T01:00:00.000Z')", [BOT]);
  members = await import('@/lib/bots/members');
});
beforeEach(async () => {
  await db.execute('DELETE FROM bot_members');
  await db.execute('DELETE FROM bot_invites');
  await db.execute('DELETE FROM chat_assignees');
  await members.addMember(BOT, 'mate');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const threads = async () => {
  const { GET } = await import('@/app/api/chat/threads/route');
  return GET(request('GET', undefined, `?bot_id=${BOT}`));
};

it('同事能看会话和客户资料，外人不能', async () => {
  const customer = await import('@/app/api/chat/customer/route');
  as('mate');
  const res = await threads();
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data.team.map((x: { id: string }) => x.id)).toEqual(['owner', 'mate']);
  expect(data.me).toBe('mate');
  expect(JSON.stringify(data)).not.toContain('secret-token');
  expect((await customer.GET(request('GET', undefined, `?bot_id=${BOT}&peer_id=9`))).status).toBe(200);
  as('stranger');
  expect((await threads()).status).toBeGreaterThanOrEqual(403);
  expect((await customer.GET(request('GET', undefined, `?bot_id=${BOT}&peer_id=9`))).status).toBeGreaterThanOrEqual(403);
});

it('同事看不了别的机器人', async () => {
  as('mate');
  const { GET } = await import('@/app/api/chat/threads/route');
  expect((await GET(request('GET', undefined, '?bot_id=x-bot'))).status).toBeGreaterThanOrEqual(403);
});

it('同事改不了设置，不能请人、去掉别人、改话术', async () => {
  await members.addMember(BOT, 'other');
  const team = await import('@/app/api/bots/[bot_id]/members/route');
  const one = await import('@/app/api/bots/[bot_id]/members/[user_id]/route');
  const settings = await import('@/app/api/bots/[bot_id]/settings/route');
  const phrases = await import('@/app/api/bots/[bot_id]/phrases/route');
  as('mate');
  const refused = await Promise.all([
    team.GET(request('GET'), params),
    team.POST(request('POST'), params),
    team.DELETE(request('DELETE'), params),
    one.DELETE(request('DELETE'), { params: Promise.resolve({ bot_id: BOT, user_id: 'other' }) }),
    settings.PUT(request('PUT', {}), params),
    phrases.POST(request('POST', { phrases: [{ group: '', title: 'a', content: 'b' }] }), params),
  ]);
  for (const res of refused) expect(res.status).toBeGreaterThanOrEqual(403);
  expect(await members.isMember(BOT, 'other')).toBe(true);
  expect((await (await phrases.GET(request('GET'), params)).json()).canManage).toBe(false);
});

it('邀请链接：点了才加入；换新的、作废或过期后不能再用', async () => {
  const { POST } = await import('@/app/api/join/route');
  const joinWith = async (id: string, token: string) => {
    as(id);
    return (await POST(request('POST', { token }))).status;
  };
  const first = await members.createInvite(BOT);
  const second = await members.createInvite(BOT);
  expect(await joinWith('other', first.token)).toBe(404);
  expect(await members.isMember(BOT, 'other')).toBe(false);
  expect(await joinWith('other', second.token)).toBe(200);
  expect(await members.isMember(BOT, 'other')).toBe(true);
  // 主人自己点了不会变成同事
  expect(await joinWith('owner', second.token)).toBe(200);
  expect(await members.isMember(BOT, 'owner')).toBe(false);
  await db.execute('UPDATE bot_invites SET expires_at = ?', [Date.now() - 1]);
  expect(await joinWith('stranger', second.token)).toBe(404);
  const third = await members.createInvite(BOT);
  await members.cancelInvite(BOT);
  expect(await joinWith('stranger', third.token)).toBe(404);
  expect(await joinWith('stranger', '')).toBe(404);
});

it('去掉或自己退出后马上看不到，跟着的会话也放下', async () => {
  const { DELETE } = await import('@/app/api/bots/[bot_id]/members/[user_id]/route');
  await members.addMember(BOT, 'other');
  await members.assignChat(BOT, peer, 'mate');
  const { token } = await members.createInvite(BOT);
  as('owner');
  expect((await DELETE(request('DELETE'), { params: Promise.resolve({ bot_id: BOT, user_id: 'mate' }) })).status).toBe(200);
  expect((await members.listAssignees(BOT)).size).toBe(0);
  as('mate');
  expect((await threads()).status).toBeGreaterThanOrEqual(403);
  // 原来那条链接跟着作废，不能再用它回来
  const { POST } = await import('@/app/api/join/route');
  expect((await POST(request('POST', { token }))).status).toBe(404);
  as('other');
  expect((await threads()).status).toBe(200);
  expect((await DELETE(request('DELETE'), { params: Promise.resolve({ bot_id: BOT, user_id: 'other' }) })).status).toBe(200);
  expect((await threads()).status).toBeGreaterThanOrEqual(403);
});

it('谁先接手归谁，能转给同事，不能转给外人，处理完放下', async () => {
  const pause = await import('@/app/api/chat/pause/route');
  const assign = await import('@/app/api/chat/assign/route');
  const handled = await import('@/app/api/chat/handled/route');
  const who = async () => (await members.listAssignees(BOT)).get('contact:9') ?? null;
  as('mate');
  expect((await pause.PUT(request('PUT', { ...chat, paused: true }))).status).toBe(200);
  expect(await who()).toBe('mate');
  // 主人也点一次，不会抢走
  as('owner');
  await pause.PUT(request('PUT', { ...chat, paused: true }));
  expect(await who()).toBe('mate');
  expect((await (await threads()).json()).threads[0].assignee).toBe('mate');
  expect((await assign.PUT(request('PUT', { ...chat, user_id: 'stranger' }))).status).toBe(400);
  expect((await assign.PUT(request('PUT', { ...chat, user_id: 'owner' }))).status).toBe(200);
  expect(await who()).toBe('owner');
  expect((await handled.PUT(request('PUT', chat))).status).toBe(200);
  expect(await who()).toBe(null);
  // 点错了可以恢复，也还给原来的人；不在一起接待的人不行
  const undo = { reason: 'human', paused_until: null };
  await handled.PUT(request('PUT', { ...chat, undo: { ...undo, assignee: 'stranger' } }));
  expect(await who()).toBe(null);
  await handled.PUT(request('PUT', { ...chat, undo: { ...undo, assignee: 'owner' } }));
  expect(await who()).toBe('owner');
  // 过了很久没再回过，下次谁都能接
  await db.execute('UPDATE chat_assignees SET assigned_at = 1');
  expect(await who()).toBe(null);
  as('mate');
  await pause.PUT(request('PUT', { ...chat, paused: true }));
  expect(await who()).toBe('mate');
});

it('同事只能发给和机器人聊过的人', async () => {
  const { POST } = await import('@/app/api/chat/send/route');
  const plan = await import('@/app/api/chat/customer/follow-ups/route');
  as('mate');
  expect((await POST(request('POST', { ...chat, peer_id: '12345', text: '你好', platform: 'telegram' }))).status).toBe(404);
  expect((await plan.POST(request('POST', { bot_id: BOT, peer_id: '12345', action: 'remind', text: '你好', due_at: Date.now() + 60_000, keeps: false }))).status).toBe(404);
  expect((await plan.POST(request('POST', { bot_id: BOT, peer_id: '9', action: 'remind', text: '你好', due_at: Date.now() + 60_000, keeps: false }))).status).toBe(200);
});

it('没有同事时不带谁在跟，也不记', async () => {
  await db.execute('DELETE FROM bot_members');
  as('owner');
  await members.claimChat({ id: BOT, ownerId: 'owner' }, peer, 'owner');
  expect((await members.listAssignees(BOT)).size).toBe(0);
  expect(await (await threads()).json()).not.toHaveProperty('team');
});

it('登录后回到原来那一页，只认本站的地址', () => {
  expect(pageAfterSignIn('/zh-CN/join/abc')).toBe('/join/abc');
  expect(pageAfterSignIn('/en/adapter/telegram/1?with=contact%3A2')).toBe('/adapter/telegram/1?with=contact%3A2');
  expect(pageAfterSignIn('/dashboard')).toBe('/dashboard');
  for (const bad of [null, '', '/', '/zh-CN', '//evil.test', '/\\evil.test', 'https://evil.test/a', '/zh-CN//evil.test', '/\t/evil.test', 'javascript:alert(1)', '/\t/[']) expect(pageAfterSignIn(bad)).toBe('/dashboard');
});

/** 放在最后：删掉这几张表，像刚升级、还没执行迁移时那样 */
it('还没更新数据库时，会话照常能用', async () => {
  for (const table of ['bot_members', 'bot_invites', 'chat_assignees']) await db.execute(`DROP TABLE ${table}`);
  const pause = await import('@/app/api/chat/pause/route');
  as('owner');
  expect((await threads()).status).toBe(200);
  expect((await pause.PUT(request('PUT', { ...chat, paused: true }))).status).toBe(200);
  expect((await pause.PUT(request('PUT', { ...chat, paused: false }))).status).toBe(200);
  as('mate');
  expect((await threads()).status).toBeGreaterThanOrEqual(403);
});
