import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 导出聊天记录，和按保留时间自动删除 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-records-'));
const session = vi.hoisted(() => ({ id: 'alice' }));
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const DAY = 24 * 60 * 60 * 1000;
let db: typeof import('@/lib/data-layer').db;
let download: typeof import('@/app/api/bots/[bot_id]/export/route').GET;
let save: typeof import('@/app/api/bots/[bot_id]/settings/route').PUT;
let retention: typeof import('@/lib/chat/retention');
let logs: typeof import('@/lib/kv/kv-logs');
let store: ReturnType<typeof import('@/lib/persistence').getChatStore>;
let defaults: typeof import('@/lib/bots/bot-settings').DEFAULT_BOT_SETTINGS;
let settings: typeof import('@/lib/bots/bot-settings');
let n = 0;

const params = (bot_id = 'shop') => ({ params: Promise.resolve({ bot_id }) });
const add = async (peerId: string, text: string, daysAgo: number, more: object = {}, botId = 'shop') => {
  const id = `m${++n}`;
  await store.appendMessage({ platform: 'telegram', botId, peerType: 'contact', peerId, cap: 500, message: { id, role: 'user', text, timestamp: 1, ...more } });
  await db.execute('UPDATE messages SET created_at = ? WHERE id LIKE ?', [new Date(Date.now() - daysAgo * DAY).toISOString(), `%:${(more as { id?: string }).id ?? id}`]);
};
const setKeep = async (keepDays: number, keepDaysWas?: number) =>
  save(new NextRequest('http://t/api', { method: 'PUT', body: JSON.stringify({ ...defaults, keepDays, keepDaysWas: keepDaysWas ?? (await settings.getBotSettings('shop')).keepDays }) }), params());
const texts = async () => (await db.query<{ content: string }>('SELECT content FROM messages ORDER BY created_at')).map((x) => x.content);

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  await (await import('@/lib/database/sql-migrate')).runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  const data = await import('@/lib/persistence/data');
  for (const id of ['shop', 'other']) {
    await data.saveBot({ id, platform: 'telegram', name: id, enabled: true, ownerId: 'alice', config: {}, createdAt: 1, updatedAt: 1 } as BotConfig);
  }
  download = (await import('@/app/api/bots/[bot_id]/export/route')).GET;
  save = (await import('@/app/api/bots/[bot_id]/settings/route')).PUT;
  retention = await import('@/lib/chat/retention');
  logs = await import('@/lib/kv/kv-logs');
  store = (await import('@/lib/persistence')).getChatStore();
  settings = await import('@/lib/bots/bot-settings');
  defaults = settings.DEFAULT_BOT_SETTINGS;
});

beforeEach(async () => {
  session.id = 'alice';
  later.length = 0;
  await db.execute('DELETE FROM messages');
  await db.execute('DELETE FROM bot_settings');
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('导出的表格能看出谁在什么时候说了什么，不会被当成公式执行', async () => {
  await store.upsertContact({ platform: 'telegram', botId: 'shop', contact: { id: '1', name: '小林' } });
  await add('1', '=HYPERLINK("http://x")', 3);
  await add('1', '有的，\n加 5 元', 2, { role: 'bot' });
  await add('1', '我来回', 1, { role: 'bot', id: 'me-1' });
  await add('1', '周六八折', 0.5, { role: 'bot', broadcast: true });
  await add('9', '别人的机器人', 1, {}, 'other');
  const res = await download(new NextRequest('http://t/api?timezone=Asia/Shanghai'), params());
  expect(res.headers.get('content-disposition')).toContain('attachment');
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = new TextDecoder().decode(bytes).split('\r\n');
  expect(rows[0]).toBe('时间,类型,会话,会话编号,谁说的,内容');
  expect(rows[1]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,私聊,小林,1,小林,"'=HYPERLINK\(""http:\/\/x""\)"$/);
  expect(rows[2]).toContain('机器人,"有的，\n加 5 元"');
  expect(rows[3]).toContain('我,我来回');
  expect(rows[4]).toContain('群发,周六八折');
  expect(rows.join()).not.toContain('别人的机器人');
});

it('超过一页的会话也按时间导出完整', async () => {
  // 一次写完：一句一句写，机器忙的时候会超时
  const long = Array.from({ length: 510 }, (_, i) => [`long:${i}`, `第${i}句`, new Date(Date.now() - (600 - i) * 1000).toISOString()]);
  await db.execute(
    `INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES ${long.map(() => "(?, 'telegram', 'shop', '-5', 'group', 'user', ?, ?)").join(', ')}`,
    long.flat(),
  );
  const rows = (await (await download(new NextRequest('http://t/api?timezone=bad'), params())).text()).trim().split('\r\n').slice(1);
  expect(rows.map((x) => x.split(',').at(-1))).toEqual(Array.from({ length: 510 }, (_, i) => `第${i}句`));
});

it('别人不能导出', async () => {
  session.id = 'bob';
  expect((await download(new NextRequest('http://t/api'), params())).status).toBeGreaterThanOrEqual(403);
});

it('默认什么都不删；选了天数后只删这个机器人更早的', async () => {
  await add('1', '很久以前', 40);
  await add('1', '最近', 10);
  await add('9', '其他机器人的旧消息', 400, {}, 'other');
  await logs.appendEventLog('telegram', 'shop', { id: 'old', type: 'message', platform: 'telegram', botId: 'shop', timestamp: Date.now() - 40 * DAY });
  await logs.appendEventLog('telegram', 'shop', { id: 'new', type: 'message', platform: 'telegram', botId: 'shop', timestamp: Date.now() });
  expect(await retention.purgeOldChats({ id: 'shop', platform: 'telegram' })).toBe(0);
  later.length = 0;
  expect((await setKeep(0)).status).toBe(200);
  expect(later).toHaveLength(0);
  expect((await setKeep(7)).status).toBe(400);
  expect(await texts()).toHaveLength(3);

  expect((await setKeep(30)).status).toBe(200);
  for (const run of later.splice(0)) await run();
  expect(await texts()).toEqual(['其他机器人的旧消息', '最近']);
  expect((await logs.getEventLogs('telegram', 'shop')).map((x) => x.id)).toEqual(['new']);
});

it('保存别的设置时不带保留天数，就不会改掉它，也不会删记录', async () => {
  await add('1', '旧的', 40);
  await setKeep(30);
  later.length = 0;
  await setKeep(0);
  const { keepDays: _, ...rest } = defaults;
  const res = await save(new NextRequest('http://t/api', { method: 'PUT', body: JSON.stringify({ ...rest, welcome: '你好' }) }), params());
  expect((await res.json()).settings).toMatchObject({ welcome: '你好', keepDays: 0 });
  expect(later).toHaveLength(0);
  expect(await texts()).toEqual(['旧的']);
});

it('只发改过的几项，别的都不动，也不会被补成默认值', async () => {
  const put = (body: object) => save(new NextRequest('http://t/api', { method: 'PUT', body: JSON.stringify(body) }), params());
  await put({ ...defaults, welcome: '你好', groupMentionOnly: true });
  expect((await put({ failureReply: '稍后再试' })).status).toBe(200);
  expect((await put({})).status).toBe(200);
  expect(await settings.getBotSettings('shop')).toMatchObject({ welcome: '你好', groupMentionOnly: true, failureReply: '稍后再试' });
});

it('页面上的保留时间已经过时，不会按它改', async () => {
  await add('1', '旧的', 200);
  later.length = 0;
  expect((await setKeep(180, 90)).status).toBe(409);
  expect((await settings.getBotSettings('shop')).keepDays).toBe(0);
  expect(later).toHaveLength(0);
});

it('暂停机器人时别处刚改成一直保留，不会被改回去', async () => {
  await setKeep(30);
  const queryOne = db.queryOne.bind(db);
  const spy = vi.spyOn(db, 'queryOne').mockImplementationOnce(async (...args: Parameters<typeof queryOne>) => {
    const row = await queryOne(...args);
    await settings.saveBotSettings('shop', { ...defaults, keepDays: 0 });
    return row as never;
  });
  await settings.setBotPaused('shop', true);
  spy.mockRestore();
  expect(await settings.getBotSettings('shop')).toMatchObject({ keepDays: 0, paused: true });
});

it('全部过期时，正好写进来的新记录留得下', async () => {
  const entry = (id: string, timestamp: number) => ({ id, type: 'message', platform: 'telegram', botId: 'trim', timestamp });
  await logs.appendEventLog('telegram', 'trim', entry('a', 1));
  await logs.appendEventLog('telegram', 'trim', entry('b', 2));
  await logs.trimEventLog('telegram', 'trim', 1000);
  expect(await logs.getEventLogs('telegram', 'trim')).toEqual([]);
  await logs.appendEventLog('telegram', 'trim', entry('c', 1));
  await logs.appendEventLog('telegram', 'trim', entry('d', 5000));
  await logs.trimEventLog('telegram', 'trim', 1000);
  expect((await logs.getEventLogs('telegram', 'trim')).map((x) => x.id)).toEqual(['d']);
});

it('每小时检查一次，只处理设了天数的', async () => {
  await add('1', '旧的', 100);
  await add('9', '其他机器人的旧消息', 400, {}, 'other');
  await setKeep(90);
  await retention.purgeOldChatsIfDue();
  expect(await texts()).toEqual(['其他机器人的旧消息']);
  await add('1', '又一条旧的', 100);
  await retention.purgeOldChatsIfDue();
  expect(await texts()).toHaveLength(2);
});
