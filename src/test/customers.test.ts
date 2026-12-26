import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

/** 客户名单：几个机器人的客户放在一起，筛选和导出 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-customers-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: ['bots:update'] as string[] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const bots = [
  { id: 'b1', name: '小店', platform: 'telegram' },
  { id: 'b2', name: '分店', platform: 'line' },
];
const names = (people: { peerId: string }[]) => people.map((p) => p.peerId);
let list: typeof import('@/lib/customers/list');

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  const data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', '${id}', 1, '2026-01-01', '2026-01-01')`);
  for (const bot of [...bots, { id: 'x1', name: '别人的', platform: 'telegram' }]) {
    await data.saveBot({ ...bot, platform: bot.platform as 'telegram', enabled: true, config: {}, ownerId: bot.id === 'x1' ? 'bob' : 'alice', createdAt: 1, updatedAt: 1 });
  }
  const say = (bot: string, peer: string, day: string, role = 'user', type = 'contact') =>
    db.execute('INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      `${bot}${peer}${day}${role}`, bots.find((b) => b.id === bot)?.platform ?? 'telegram', bot, peer, type, role, '你好', `2026-12-${day}T01:00:00.000Z`,
    ]);
  await say('b1', '1', '01');
  await say('b1', '1', '20');
  await say('b2', '2', '22');
  await say('b1', 'group', '23', 'user', 'group');
  await say('b1', 'sent-only', '24', 'bot');
  await say('x1', '9', '25');
  await db.execute("INSERT INTO contacts (peer_id, platform, bot_id, name, updated_at) VALUES ('1', 'telegram', 'b1', '小李_100%', '2026-12-20'), ('2', 'line', 'b2', '=cmd()', '2026-12-20')");
  const { saveProfile, setField, saveMood } = await import('@/lib/customers/profile');
  await setField('b1', '1', { key: 'phone', label: '', value: '13800138000', source: 'bot' });
  await setField('b1', '1', { key: 'custom:人数', label: '人数', value: '3 位', source: 'bot' });
  await saveProfile('b1', '1', { addTag: '老客' });
  // 聊天已经删掉，只剩主人记的
  await saveProfile('b2', 'gone', { remark: '王姐', note: '要靠窗' });
  await saveMood('b2', 'only-mood', '着急', 1);
  list = await import('@/lib/customers/list');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('私聊过的和记过资料的都在，最近说话的在前；群、只发出去过的、别人的不在', async () => {
  const { people, tags, anyone } = await list.findCustomers(bots, {});
  expect(names(people)).toEqual(['2', '1', 'gone']);
  expect(people[2].lastAt).toBeNull();
  expect(tags).toEqual(['老客']);
  expect(anyone).toBe(true);
  expect(await list.findCustomers([], { q: 'a' })).toEqual({ people: [], tags: [], anyone: false });
});

it('按机器人、标签、留没留资料、名字、电话和备注找', async () => {
  const find = async (filter: Parameters<typeof list.findCustomers>[1]) => names((await list.findCustomers(bots, filter)).people);
  expect(await find({ bot: 'b2' })).toEqual(['2', 'gone']);
  // 网址里写别人的机器人也看不到
  expect(await find({ bot: 'x1' })).toEqual([]);
  expect(await find({ tag: '老客' })).toEqual(['1']);
  expect(await find({ detailsOnly: true })).toEqual(['1']);
  expect(await find({ q: '小李' })).toEqual(['1']);
  expect(await find({ q: '_' })).toEqual(['1']);
  expect(await find({ q: '8001380' })).toEqual(['1']);
  expect(await find({ q: '靠窗' })).toEqual(['gone']);
  expect(await find({ q: '没有这个人' })).toEqual([]);
});

it('写坏的资料不影响别的客户；名字不分大小写', async () => {
  const { db } = await import('@/lib/data-layer');
  for (const [i, json] of ['{', 'null', '[null, {"key":"phone"}]'].entries()) {
    await db.execute("INSERT INTO customer_profiles (bot_id, peer_id, remark, fields_json, ignored_json, note, summary, mood, updated_at) VALUES ('b2', ?, ?, ?, '[]', '', '', '', 1)", [`bad${i}`, `坏${i}`, json]);
  }
  await db.execute("UPDATE contacts SET name = 'Élodie' WHERE peer_id = '2'");
  expect(names((await list.findCustomers(bots, { q: '坏' })).people).sort()).toEqual(['bad0', 'bad1', 'bad2']);
  expect(names((await list.findCustomers(bots, { q: 'élo' })).people)).toEqual(['2']);
  await db.execute("DELETE FROM customer_profiles WHERE peer_id LIKE 'bad%'");
  await db.execute("UPDATE contacts SET name = '=cmd()' WHERE peer_id = '2'");
});

it('导出筛出来的人：自己加的项目各占一列，公式不会执行；没有权限的不能导出', async () => {
  const { GET } = await import('@/app/api/customers/export/route');
  const get = (query = '') => GET(new NextRequest(`http://x/api/customers/export?timezone=Asia/Shanghai${query}`));
  const lines = (await (await get()).text()).trim().split('\r\n');
  expect(lines[0]).toBe('名字,称呼,电话,邮箱,地址,生日,人数,标签,备注,最近说话,机器人,平台上的名字,用户编号');
  expect(lines[1]).toMatch(/^'=cmd\(\),/);
  expect(lines[2]).toBe('小李_100%,,13800138000,,,,3 位,老客,,2026-12-20 09:00:00,小店,小李_100%,1');
  expect(lines[3]).toMatch(/^王姐,/);
  expect(lines).toHaveLength(4);
  expect((await (await get('&show=details')).text()).trim().split('\r\n')).toHaveLength(2);
  state.user = { id: 'bob', permissions: ['bots:update'] };
  expect((await (await get()).text()).trim().split('\r\n')).toHaveLength(2);
  state.user = { id: 'alice', permissions: ['bots:read'] };
  expect((await get()).status).toBe(403);
});
