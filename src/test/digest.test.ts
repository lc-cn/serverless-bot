import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { BotConfig } from '@/types';

/** 每天、每周的总结 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-digest-'));
let refuse = false;
const sent: { to: string; text: string }[] = [];
const MONDAY = Date.parse('2026-12-21T01:30:00Z'); // 上海周一早上 9:30
const HALF_HOUR = 30 * 60 * 1000;
const bot = { id: 'b1', platform: 'telegram', name: '小店', enabled: true, config: { accessToken: 't' }, ownerId: 'alice', createdAt: 1, updatedAt: 1 } as BotConfig;
let digest: typeof import('@/lib/bots/digest');
let settings: typeof import('@/lib/bots/bot-settings');
let stats: typeof import('@/lib/bots/bot-stats');
let db: (typeof import('@/lib/data-layer'))['db'];

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.example');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  await (await import('@/lib/persistence/data')).saveBot(bot);
  digest = await import('@/lib/bots/digest');
  settings = await import('@/lib/bots/bot-settings');
  stats = await import('@/lib/bots/bot-stats');
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(async (target, message) => {
    if (refuse) return { success: false, error: 'HTTP 502' };
    sent.push({ to: String((target as { userId?: string }).userId), text: message.map((s) => (s.data as { text?: string }).text ?? '').join('') });
    return { success: true, messageId: '1' };
  });
  const slot = (iso: string) => Math.floor(Date.parse(iso) / HALF_HOUR);
  const add = (iso: string, c: number[], o: number[]) => Promise.all([
    db.execute('INSERT INTO bot_message_stats (bot_id, slot, received, replied, ai, failed) VALUES (?, ?, ?, ?, ?, ?)', ['b1', slot(iso), ...c]),
    db.execute('INSERT INTO bot_outcomes (bot_id, slot, needed, handed, filled) VALUES (?, ?, ?, ?, ?)', ['b1', slot(iso), ...o]),
  ]);
  await add('2026-12-10T04:00:00Z', [5, 5, 5, 0], [0, 0, 0]);
  await add('2026-12-13T16:00:00Z', [4, 4, 2, 0], [1, 1, 0]); // 上海周一零点，算上周
  await add('2026-12-20T15:30:00Z', [6, 5, 2, 1], [1, 0, 2]); // 上海周日 23:30
  await add('2026-12-20T16:00:00Z', [9, 9, 9, 0], [0, 0, 0]); // 已经是这周一
  await db.execute('INSERT INTO bot_chatters (bot_id, chatter_id, first_at, last_at) VALUES (?, ?, ?, ?)', ['b1', '1', Date.parse('2026-12-01'), Date.parse('2026-12-15')]);
  await db.execute('INSERT INTO bot_chatters (bot_id, chatter_id, first_at, last_at) VALUES (?, ?, ?, ?)', ['b1', '2', Date.parse('2026-12-16'), Date.parse('2026-12-16')]);
  await db.execute('INSERT INTO bot_chatters (bot_id, chatter_id, first_at, last_at) VALUES (?, ?, ?, ?)', ['b1', '3', MONDAY, MONDAY]);
  await db.execute("INSERT INTO bot_unanswered (bot_id, id, question, times, last_at) VALUES ('b1', 'q', '能开发票吗', 2, ?)", [Date.parse('2026-12-18')]);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('周一早上 9 点到晚上 9 点发上周的，每天的发昨天的', () => {
  const period = (d: 'off' | 'daily' | 'weekly', at: number) => digest.digestPeriod({ digest: d, timezone: 'Asia/Shanghai' }, at);
  expect(period('weekly', MONDAY)).toEqual({ today: '2026-12-21', days: 7, from: '2026-12-14' });
  expect(period('weekly', MONDAY - 3_600_000)).toBeNull();
  expect(period('weekly', MONDAY + 86_400_000)).toBeNull();
  expect(period('daily', MONDAY + 86_400_000)).toEqual({ today: '2026-12-22', days: 1, from: '2026-12-21' });
  expect(period('daily', MONDAY + 12 * 3_600_000)).toBeNull();
  expect(period('off', MONDAY)).toBeNull();
  expect(digest.digestPeriod({ digest: 'daily', timezone: 'Mars/X' }, MONDAY)).toBeNull();
});

it('没设通知的不发；设了的只发一次，数字按当地的日子算', async () => {
  await digest.sendDigestsIfDue(MONDAY);
  expect(sent).toEqual([]);
  await settings.saveBotSettings('b1', { ...settings.DEFAULT_BOT_SETTINGS, notifyTo: { type: 'private', id: '99', name: '店主' } });
  await digest.sendDigestsIfDue(MONDAY + 300_000);
  expect(sent).toEqual([]);
  await settings.updateBotSettings('b1', (old) => ({ ...old, digest: 'weekly' }));
  refuse = true;
  await digest.sendDigestsIfDue(MONDAY + 600_000);
  expect(sent).toEqual([]);
  refuse = false;
  await digest.sendDigestsIfDue(MONDAY + 1_800_000);
  await digest.sendDigestsIfDue(MONDAY + 1_200_000);
  expect(sent).toHaveLength(1);
  expect(sent[0].to).toBe('99');
  expect(sent[0].text.split('\n')).toEqual([
    '📊 机器人「小店」上周（12月14日到12月20日）',
    '2 个人来找你，1 个是新来的，一共 10 条消息，比前一周多 100%',
    '机器人自己答好 8 条，占 80%',
    '2 份资料问齐了，在“客户”里看',
    '2 条要你来回',
    '1 条没有回成功，原因在“记录”里',
    '没答上来的，补上答案下次就会了：',
    '· 能开发票吗',
    'https://bot.example/adapter/telegram/b1',
  ]);
});

it('没有人来过不发；英文机器人写英文；没升级数据库时照样能看数字', async () => {
  const period = { today: '2026-12-02', days: 1, from: '2026-12-01' };
  expect(await digest.writeDigest(bot, settings.DEFAULT_BOT_SETTINGS, period)).toBeNull();
  const text = await digest.writeDigest({ ...bot, name: 'Shop' }, { ...settings.DEFAULT_BOT_SETTINGS, timezone: 'Europe/London' }, { today: '2026-12-21', days: 7, from: '2026-12-14' });
  expect(text).toContain('📊 Bot (机器人) “Shop”, last week (Dec 14 – Dec 20)');
  await stats.recordOutcome('b1', { needed: 1, handed: 0, filled: 0 });
  await stats.recordOutcome('b1', { needed: 2, handed: 1, filled: 1 });
  expect(await db.queryOne('SELECT needed, handed, filled FROM bot_outcomes WHERE bot_id = ? ORDER BY slot DESC LIMIT 1', ['b1'])).toEqual({ needed: 3, handed: 1, filled: 1 });
  await db.execute('DROP TABLE bot_outcomes');
  expect((await stats.getBotStats('b1', 0)).slots[0]).toMatchObject({ received: 5, needed: 0 });
});
