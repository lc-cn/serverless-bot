import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 机器人接到主人的个人账号，替他回客人 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-business-'));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const config = { id: 'tg', platform: 'telegram', name: 'tg', enabled: true, ownerId: 'alice', config: { accessToken: '9:t', secret: 's' }, createdAt: 1, updatedAt: 1 } as BotConfig;
const OWNER = { id: 1, first_name: '店主', is_bot: false, language_code: 'zh-hans' };
const customer = (id: number) => ({ id, first_name: `客人${id}`, is_bot: false });
const connectionOf = (id: string, user: object, extra: object = {}) => ({ id, user, user_chat_id: 1, date: 1, is_enabled: true, rights: { can_reply: true }, ...extra });
/** 平台那边现在的状态 */
let links: Record<string, any> = {};
let calls: { method: string; body: any }[] = [];
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let tg: import('@/adapters/telegram/bot').TelegramBot;
let settings: typeof import('@/lib/bots/bot-settings');
let accounts: typeof import('@/adapters/telegram/personal-accounts');
let messagesOf: (id: string) => Promise<string[]>;

let n = 0;
const update = async (body: object) => {
  const res = await webhook(
    new NextRequest('http://x/api/webhook/telegram/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify({ update_id: ++n, ...body }) }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'tg' }) },
  );
  expect(res.status).toBe(200);
};
const business = (from: object, chat: number, extra: object = {}) =>
  update({ business_message: { message_id: n + 100, business_connection_id: 'C', date: 1, from, chat: { id: chat, type: 'private', first_name: 'x' }, text: '几点开门', ...extra } });
const connect = (id: string, user: object, extra: object = {}) => update({ business_connection: connectionOf(id, user, extra) });
const sent = () => calls.filter((c) => c.method === 'sendMessage').map((c) => [c.body.business_connection_id, String(c.body.chat_id), c.body.text]);

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(name, '');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', ['alice', 'a@test.local', 'a', '2026-01-01', '2026-01-01']);
  await (await import('@/lib/persistence/data')).saveBot(config);
  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  const added = await POST(new NextRequest('http://x/api', { method: 'POST', body: JSON.stringify({ reply: { kind: 'text', texts: ['10 点'] } }) }), { params: Promise.resolve({ bot_id: 'tg' }) });
  expect(added.status).toBe(200);
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  settings = await import('@/lib/bots/bot-settings');
  accounts = await import('@/adapters/telegram/personal-accounts');
  tg = new (await import('@/adapters/telegram/bot')).TelegramBot(config);
  const { getChatStore } = await import('@/lib/persistence');
  messagesOf = async (peerId) => (await getChatStore().listMessages({ platform: 'telegram', botId: 'tg', peerType: 'contact', peerId, limit: 20, offset: 0 })).map((m) => m.text).sort();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = url.split('/').at(-1)!;
    calls.push({ method, body: JSON.parse(String(init.body ?? '{}')) });
    const known = links[JSON.parse(String(init.body ?? '{}')).business_connection_id];
    if (method === 'getBusinessConnection') return Response.json(known ? { ok: true, result: known } : { ok: false, description: 'Bad Request: BUSINESS_CONNECTION_INVALID' });
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  links = {};
  await settings.updateBotSettings('tg', (old) => ({ ...old, personalAccounts: [] }));
  await connect('C', OWNER);
  await accounts.allowAccount('tg', '1', true);
  calls = [];
});
const pausedUntil = (peerId: string) => settings.getChatPausedUntil('tg', { peerType: 'contact', peerId });
const text = (s: string) => [{ type: 'text' as const, data: { text: s } }];

it('客人找主人本人时，用主人的账号回；和直接找机器人的聊天互不影响，群发只算后一种', async () => {
  await business(customer(7), 7);
  expect(sent()).toEqual([['C', '7', '10 点']]);
  await tg.sendMessage({ type: 'private', userId: '7@1' }, text('在的'));
  expect(sent()[1]).toEqual(['C', '7', '在的']);
  await update({ message: { message_id: 1, date: 1, from: customer(7), chat: { id: 7, type: 'private' }, text: '在吗' } });
  expect(sent()[2]).toEqual([undefined, '7', '10 点']);
  await tg.sendMessage({ type: 'private', userId: '7' }, text('提醒'));
  expect(sent()[3]).toEqual([undefined, '7', '提醒']);
  expect(await messagesOf('7')).toEqual(['10 点', '在吗'].sort());
  const { listAudience } = await import('@/lib/broadcast/store');
  expect((await listAudience(config)).peers.map((p) => p.id)).toEqual(['7']);
});

it('没允许的账号：消息不回、不记，在设置里能看到；允许以后才处理', async () => {
  const stranger = { id: 50, first_name: '陌生人', is_bot: false };
  await connect('S', stranger);
  await business(customer(20), 20, { business_connection_id: 'S' });
  await business(stranger, 7, { business_connection_id: 'S', text: '冒充' });
  expect(calls).toEqual([]);
  expect(await messagesOf('20@50')).toEqual([]);
  expect(await pausedUntil('7@50')).toBeNull();
  expect(await accounts.personalAccounts('tg')).toContainEqual({ id: '50', name: '陌生人 (ID 50)', link: 'S', canReply: true, connected: true, allowed: false });
  await accounts.allowAccount('tg', '50', true);
  await business(customer(20), 20, { business_connection_id: 'S' });
  expect(sent()).toEqual([['S', '20', '10 点']]);
  // 再多陌生人也挤不掉允许过的
  for (let i = 0; i < 15; i++) await connect(`X${i}`, { id: 900 + i, first_name: 'x' });
  expect((await accounts.personalAccounts('tg')).filter((a) => a.allowed)).toHaveLength(2);
  expect(await accounts.personalAccounts('tg')).toHaveLength(12);
});

it('等着允许的陌生人再多，漏了通知的账号也能补上；黑名单对个人账号里的聊天一样有效', async () => {
  for (let i = 0; i < 12; i++) await connect(`Y${i}`, { id: 800 + i, first_name: 'y' });
  links.E = connectionOf('E', OWNER);
  await business(customer(30), 30, { business_connection_id: 'E' });
  expect(sent()).toEqual([['E', '30', '10 点']]);
  const { PermissionChecker } = await import('@/core/flow/permission-checker');
  const event = { type: 'message', subType: 'private', platform: 'telegram', sender: { userId: '30@1', role: 'normal' } } as any;
  const rule = { allowRoles: ['normal'], allowEnvironments: ['private'] } as any;
  expect(PermissionChecker.check(event, { ...rule, denyUsers: ['30'] })).toBe(false);
  expect(PermissionChecker.check(event, { ...rule, allowUsers: ['30'] })).toBe(true);
});

it('选提醒谁时没有个人账号里的客人；会话里看得出是哪个账号', async () => {
  await business(customer(31), 31);
  const { GET } = await import('@/app/api/chat/contacts/route');
  const { contacts } = await (await GET(new NextRequest('http://x/api/chat/contacts?platform=telegram&bot_id=tg'))).json();
  expect(contacts.filter((c: { id: string }) => c.id.includes('@'))).toEqual([]);
  const { lookOfPeers } = await import('@/lib/chat/peer-name');
  expect((await lookOfPeers(config, [{ type: 'contact', id: '31@1' }])).get('contact:31@1')).toMatchObject({ name: '客人31 → 店主 (ID 1)', nick: '客人31' });
});

it('接了两个账号时，各回各的；两个账号互相说话时不插嘴', async () => {
  const partner = { id: 2, first_name: '合伙人', is_bot: false };
  await connect('P', partner);
  await accounts.allowAccount('tg', '2', true);
  await business(customer(21), 21);
  await business(customer(21), 21, { business_connection_id: 'P' });
  expect(sent().map((x) => x[0])).toEqual(['C', 'P']);
  await business(OWNER, 21, { text: '我来说' });
  expect(await pausedUntil('21@1')).not.toBeNull();
  expect(await pausedUntil('21@2')).toBeNull();
  calls = [];
  await business(partner, 2);
  await business(OWNER, 1, { business_connection_id: 'P' });
  expect(calls).toEqual([]);
});

it('主人亲自回了，机器人在那个聊天里先停下，并记下主人说的', async () => {
  await business(customer(8), 8);
  calls = [];
  await business(OWNER, 8, { text: '我来说' });
  expect(calls).toEqual([]);
  expect(await pausedUntil('8@1')).toBeGreaterThan(Date.now() + 50 * 60_000);
  expect(await messagesOf('8@1')).toEqual(['10 点', '几点开门', '我来说'].sort());
  await business(customer(8), 8);
  expect(sent()).toEqual([]);
});

it('主人找没来过的人说话，不记内容，机器人也不插话', async () => {
  await business(OWNER, 9, { text: '私事' });
  expect(await messagesOf('9@1')).toEqual([]);
  await business(customer(9), 9);
  expect(sent()).toEqual([]);
});

it('官方号的验证码、别的机器人、自动问候、收藏夹和机器人自己发的都不处理', async () => {
  await business({ id: 777000, first_name: 'Telegram', is_bot: false }, 777000, { text: 'Login code: 12345' });
  await business({ ...customer(10), is_bot: true }, 10);
  await business(OWNER, 1);
  await business(OWNER, 11, { is_from_offline: true });
  await business(OWNER, 11, { sender_business_bot: { id: 9 } });
  expect(calls).toEqual([]);
  for (const id of ['777000@1', '10@1', '1@1']) expect(await messagesOf(id)).toEqual([]);
  expect(await pausedUntil('11@1')).toBeNull();
});

it('不能回消息时只收下，不运行回复；对方说得太密也一样', async () => {
  await connect('C', OWNER, { rights: {} });
  await business(customer(12), 12);
  expect(calls).toEqual([]);
  expect(await messagesOf('12@1')).toEqual(['几点开门']);
  await connect('C', OWNER);
  for (let i = 0; i < 45; i++) await business(customer(13), 13);
  expect(sent()).toHaveLength(40);
});

it('按钮：客人点的照常回，账号的主人点的不管', async () => {
  const click = (from: object) => update({ callback_query: { id: 'q', from, data: '几点', message: { message_id: 5, date: 1, business_connection_id: 'C', chat: { id: 14, type: 'private' } } } });
  await click(OWNER);
  expect(sent()).toEqual([]);
  await click(customer(14));
  expect(sent()).toEqual([['C', '14', '10 点']]);
});

it('断开后不再发，也不会改从机器人那边发；再接上不用重新允许', async () => {
  await connect('C', OWNER, { is_enabled: false });
  expect(await tg.sendMessage({ type: 'private', userId: '7@1' }, text('在的'))).toMatchObject({ success: false });
  expect(calls).toEqual([]);
  // 接上的通知没收到，来了消息再补查
  links.D = connectionOf('D', OWNER);
  await business(customer(15), 15, { business_connection_id: 'D' });
  expect(sent()).toEqual([['D', '15', '10 点']]);
  // 旧连接迟到的断开通知不算
  await connect('C', OWNER, { is_enabled: false });
  expect(await accounts.personalAccounts('tg')).toMatchObject([{ link: 'D', connected: true, allowed: true }]);
});

it('保存设置时，页面带来的名单不算数', async () => {
  const { PUT } = await import('@/app/api/bots/[bot_id]/settings/route');
  const body = { ...(await settings.getBotSettings('tg')), personalAccounts: [] };
  expect((await PUT(new NextRequest('http://x/api', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ bot_id: 'tg' }) })).status).toBe(200);
  expect(await accounts.personalAccounts('tg')).toHaveLength(1);
});

it('点了带编号的按钮，没人认领就丢掉：不回答，也不存进聊天记录；文字按钮照常回答', async () => {
  const click = (data: string) => update({ callback_query: { id: 'q', from: customer(70), data, message: { message_id: 1, chat: { id: 70, type: 'private' } } } });
  await click('#tap:done:i1:3');
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery']);
  expect(await messagesOf('70')).toEqual([]);
  await click('营业时间');
  expect(sent()).toEqual([[undefined, '70', '10 点']]);
  expect(await messagesOf('70')).toContain('营业时间');
});
