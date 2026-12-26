import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { UPSET_PROMPT } from '@/lib/bots/reply-marks';
import { findContact, leftContact } from '@/lib/customers/text';
import { saysLater } from '@/lib/canvas/graph';

/** 客人留在聊天里的电话不能丢；给模型的要求不能说给客人 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-contact-'));
let profile: typeof import('@/lib/customers/profile');
beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  const { saveBot } = await import('@/lib/persistence/data');
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('a', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')");
  await saveBot({ id: 'b', name: 'b', platform: 'telegram', enabled: true, config: {}, ownerId: 'a', createdAt: 1, updatedAt: 1 });
  profile = await import('@/lib/customers/profile');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const fields = async (peer: string) => (await profile.getProfile('b', peer)).fields.map((f) => [f.key, f.value, f.source]);

it('留了电话和邮箱就记下，已经有的不换', async () => {
  await profile.noteContact('b', '1', '蛋糕多少钱，订单 20261226001');
  expect(await fields('1')).toEqual([]);
  await profile.noteContact('b', '1', '我电话 138-0013-8000，邮箱 li@test.cn');
  expect(await fields('1')).toEqual([['phone', '138-0013-8000', 'bot'], ['email', 'li@test.cn', 'bot']]);
  await profile.noteContact('b', '1', '我妈的是 13900001111');
  expect((await fields('1'))[0][1]).toBe('138-0013-8000');
});

it('主人改掉、去掉或说不用存的，不再记回来', async () => {
  await profile.noteContact('b', '2', '13800000001');
  await profile.saveProfile('b', '2', { field: { key: 'phone', label: '', value: '13800000002', source: 'owner' } });
  expect((await profile.getProfile('b', '2')).ignored).toEqual(['13800000001']);
  await profile.saveProfile('b', '2', { field: { key: 'phone', label: '', value: '', source: 'owner' } });
  await profile.noteContact('b', '2', '13800000001 或者 13800000002');
  expect(await fields('2')).toEqual([]);
  await profile.noteContact('b', '2', '13800000003');
  expect((await fields('2'))[0][1]).toBe('13800000003');
});

it('模型把要求抄进回答时，抄的部分不发给客人', async () => {
  const { takeUnansweredMark, UNANSWERED_PROMPT, withoutInstructions } = await import('@/lib/bots/unanswered');
  const copied = takeUnansweredMark(`我们 9 点开门。\n${UNANSWERED_PROMPT}`).content;
  expect(withoutInstructions(copied)).toBe('我们 9 点开门。');
  expect(withoutInstructions(UPSET_PROMPT.replace(/\[\[.*?\]\]/, ''))).toBe('');
  const normal = '如果对方在问价格，我会照常回答。\n\n- 周一到周五：9 点到 18 点';
  for (const x of [normal, '请用一句话说清发生了什么，我帮您登记。', '可以的。发评价时不要写姓名、电话等个人信息。']) expect(withoutInstructions(x)).toBe(x);
});

it('只记对方自己的号码，拿不准的不记', () => {
  const none = { values: [], ignored: [] };
  for (const x of ['13812345678', '我电话13812345678', '+8613812345678', '林太太 138 1234 5678 想改蛋糕尺寸', '我想订两磅的蛋糕周六下午来取，电话：13812345678', 'my phone is 13812345678, please call me tomorrow afternoon']) {
    expect([x, leftContact(x, none, 'phone')?.replace(/ /g, '')]).toEqual([x, '13812345678']);
  }
  for (const x of ['你们店电话是 13812345678 吗', '订单号15912345678', '单号：15912345678', '看看 http://t.cn/13800138000', '昨天有个人用 13812345678 这个号码一直给我发广告怎么办']) expect([x, leftContact(x, none, 'phone')]).toEqual([x, null]);
  for (const x of ['logo@2x.png', 'react@19.0.1']) expect(leftContact(x, none, 'email')).toBeNull();
  expect(leftContact('li@mail.test.cn', none, 'email')).toBe('li@mail.test.cn');
  // 不直接记的，资料里还会问主人；网址和单号里的不问
  expect(findContact(['你们店电话是 13812345678 吗'], none)?.value).toBe('13812345678');
  expect(findContact(['订单号15912345678'], none)).toBeNull();
});

it('接在“不在营业时间”后面的回复，算晚点要回他；自己关掉的不算', () => {
  const nodes = (later?: boolean) => [
    { id: 'c', data: { kind: 'check' as const, by: 'hours' as const, words: [] } },
    { id: 'r', data: { kind: 'reply' as const, texts: ['下班了'], later } },
  ];
  const at = (later: boolean | undefined, out: 'yes' | 'no') => saysLater({ nodes: nodes(later), links: [{ from: 'c', out, to: 'r' }] }, nodes(later)[1]);
  expect([at(undefined, 'no'), at(false, 'no'), at(undefined, 'yes'), at(true, 'yes')]).toEqual([true, false, false, true]);
  // 营业时也会走到的，不算
  const both = { nodes: nodes(), links: [{ from: 'c', out: 'no' as const, to: 'r' }, { from: 'c', out: 'yes' as const, to: 'r' }] };
  expect(saysLater(both, nodes()[1])).toBe(false);
});
