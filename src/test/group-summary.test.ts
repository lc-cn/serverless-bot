import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotConfig, MessageEvent } from '@/types';

/** 群聊总结 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-summary-'));
const ai = vi.hoisted(() => ({ has: true, asked: [] as { system: string; material: string }[], answer: (_material: string, _system: string): string => '聊了什么\n· 定了周六爬山' }));
vi.mock('@/lib/customers/assistant', () => ({
  findBrain: async () => (ai.has ? { modelRef: 'm', prompt: '' } : null),
  ask: async (_bot: unknown, _ref: string, [system, user]: { content: string }[]) => {
    ai.asked.push({ system: system.content, material: user.content });
    return ai.answer(user.content, system.content);
  },
}));

const HOUR = 3_600_000;
const NINE_PM = Date.parse('2026-12-21T13:00:00Z'); // 上海晚上 9 点
const TG = { id: 't1', platform: 'telegram', name: '小管家', enabled: true, config: { accessToken: '1:x' }, ownerId: 'alice', createdAt: 1, updatedAt: 1 } as BotConfig;
const DC = { ...TG, id: 'd1', platform: 'discord', config: { token: 'x', applicationId: 'a', publicKey: 'k' } } as BotConfig;
let refuse: (to: string) => boolean = () => false;
const sent: { to: string; text: string }[] = [];
let db: (typeof import('@/lib/data-layer'))['db'];
let summary: typeof import('@/lib/groups/summary');
let settings: typeof import('@/lib/groups/settings');
let bots: typeof import('@/lib/bots/bot-settings');

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  const { saveBot } = await import('@/lib/persistence/data');
  await saveBot(TG);
  await saveBot(DC);
  summary = await import('@/lib/groups/summary');
  settings = await import('@/lib/groups/settings');
  bots = await import('@/lib/bots/bot-settings');
  const send = async (target: { groupId?: string; userId?: string }, message: { data: { text?: string } }[]) => {
    const to = String(target.groupId ?? target.userId);
    if (refuse(to)) return { success: false, error: 'HTTP 403' };
    sent.push({ to, text: message.map((s) => s.data.text ?? '').join('') });
    return { success: true, messageId: '1' };
  };
  for (const proto of [(await import('@/adapters/telegram/bot')).TelegramBot.prototype, (await import('@/adapters/discord/bot')).DiscordBot.prototype]) vi.spyOn(proto, 'sendMessage').mockImplementation(send as never);
});
beforeEach(async () => {
  ai.has = true;
  ai.asked = [];
  ai.answer = () => '聊了什么\n· 定了周六爬山';
  refuse = () => false;
  sent.length = 0;
  for (const t of ['communities', 'community_channels', 'community_settings', 'community_members', 'community_summaries', 'messages', 'bot_settings']) await db.execute(`DELETE FROM ${t}`);
  const { getKvRedis } = await import('@/lib/data-layer');
  const kv = getKvRedis() as unknown as Record<string, unknown>;
  for (const x of Object.values(kv)) if (x instanceof Map) x.clear();
  for (const b of ['t1', 'd1']) await bots.saveBotSettings(b, { ...bots.DEFAULT_BOT_SETTINGS, timezone: 'Asia/Shanghai', notifyTo: { type: 'private', id: '99', name: '群主' } });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const join_ = (botId: string, id: string, name: string, can: object = { hear: true }) =>
  db.execute('INSERT INTO communities (bot_id, community_id, name, active, access_json, access_at, created_at) VALUES (?, ?, ?, 1, ?, 1, 1)', [botId, id, name, JSON.stringify({ state: 'in', can })]);
const turnOn = (botId = 't1', more: object = {}) => settings.saveGroupSettings(botId, '', 'summary', { enabled: true, ...more });
let n = 0;
type From = { uid?: string; peer?: string; bot?: BotConfig };
/** 一次写进去：几百条分开写，磁盘慢时会超时 */
const sayAll = (rows: { text: string; at: number; from?: From }[]) =>
  db.execute(
    `INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, raw_data, created_at) VALUES ${rows.map(() => "(?, ?, ?, ?, 'group', 'user', ?, ?, ?)").join(', ')}`,
    rows.flatMap(({ text, at, from: { uid = String(n % 3), peer = '-100', bot = TG } = {} }) => [`m${++n}`, bot.platform, bot.id, peer, text, JSON.stringify({ from: `名字${uid}`, uid }), new Date(at).toISOString()]),
  );
const say = (text: string, at: number, from?: From) => sayAll([{ text, at, from }]);
const chat = (count: number, from: number, more: From = {}) =>
  sayAll(Array.from({ length: count }, (_, i) => ({ text: `第${i}句`, at: from + i * 1000, from: { uid: String(i % 3), ...more } })));
const run = (at: number) => summary.sendSummariesIfDue(at);
/** 打开并发好说明，从早上 10 点开始算 */
const start = async (more: object = {}) => {
  await join_('t1', '-100', '爬山群');
  await turnOn('t1', more);
  await run(NINE_PM - 11 * HOUR);
  sent.length = 0;
};

describe('说明', () => {
  it('先在群里发说明，只发一次；说明以前的话不总结', async () => {
    await join_('t1', '-100', '爬山群');
    await turnOn();
    await chat(20, NINE_PM - 12 * HOUR);
    await run(NINE_PM - 11 * HOUR);
    await run(NINE_PM - 10 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: '-100' });
    for (const x of ['AI', '30 天', '7 天', '不总结我']) expect(sent[0].text).toContain(x);
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it('说明没发出去就不开始，过一会儿再试', async () => {
    await join_('t1', '-100', '爬山群');
    await turnOn();
    refuse = () => true;
    await run(NINE_PM - 11 * HOUR);
    expect((await summary.summaryReport(TG)).places).toMatchObject([{ since: null, tried: true }]);
    await chat(20, NINE_PM - 2 * HOUR);
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
  });

  it('看不到群消息时不发说明；关掉再打开要重新发', async () => {
    await join_('t1', '-100', '爬山群', { hear: false });
    await turnOn();
    await run(NINE_PM - 11 * HOUR);
    expect(sent).toEqual([]);
    await db.execute('DELETE FROM communities');
    await start();
    await settings.saveGroupSettings('t1', '', 'summary', { enabled: false });
    await run(NINE_PM - 10 * HOUR);
    expect((await db.query("SELECT * FROM community_summaries WHERE day NOT LIKE 'promise:%'"))).toEqual([]);
  });

  it('设置读不出来时不能当成关掉', async () => {
    await start();
    const query = vi.spyOn(db, 'query').mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT DISTINCT bot_id')) return [{ bot_id: 't1' }] as never;
      throw new Error('database is gone');
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await run(NINE_PM - 9 * HOUR);
    query.mockRestore();
    errors.mockRestore();
    expect(await db.query('SELECT * FROM community_summaries')).toHaveLength(1);
  });
});

describe('到点', () => {
  it('写好发给主人，只发一次；不带名字、@ 和没放行的网址', async () => {
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    await say('@小李 周六去爬山', NINE_PM - HOUR);
    ai.answer = () => '**聊了什么**\n· @all 成员2 说周六爬山 https://spam.example/x\n· 新增成员3人';
    await run(NINE_PM - 60_000);
    expect(sent).toEqual([]);
    await run(NINE_PM + 60_000);
    await run(NINE_PM + 120_000);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('99');
    expect(sent[0].text).toContain('爬山群');
    expect(sent[0].text).toContain('用 AI 写的');
    expect(sent[0].text).toContain('新增成员3人');
    for (const x of ['@', 'spam', '成员2', '**']) expect(sent[0].text).not.toContain(x);
    expect(ai.asked[0].material).toContain('某人 周六去爬山');
    expect(ai.asked[0].material).not.toMatch(/名字|小李/);
    const stored = await db.query<{ text: string }>("SELECT text FROM community_summaries WHERE day <> 'state'");
    expect(stored[0].text).toMatch(/^sb1:/);
    expect((await summary.summaryReport(TG))).toMatchObject({ places: [{ outcome: 'sent' }], recent: [{ communityId: '-100' }] });
  });

  it('聊得少、只有一个人在说、AI 说没什么时不发', async () => {
    await start();
    await chat(9, NINE_PM - 3 * HOUR);
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
    await chat(20, NINE_PM + HOUR, { uid: '5' });
    await run(NINE_PM + 24 * HOUR);
    expect(ai.asked).toEqual([]);
    await chat(20, NINE_PM + 25 * HOUR);
    ai.answer = () => '无。';
    await run(NINE_PM + 48 * HOUR);
    expect(ai.asked).toHaveLength(1);
    expect(sent).toEqual([]);
    expect((await summary.summaryReport(TG))).toMatchObject({ places: [{ outcome: 'quiet' }], recent: [] });
  });

  it('晚了三小时以上不补发，并进下一次', async () => {
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    await run(NINE_PM + 4 * HOUR);
    expect(sent).toEqual([]);
    await run(NINE_PM + 24 * HOUR);
    expect(sent).toHaveLength(1);
    expect(ai.asked[0].material).toContain('第11句');
  });

  it('发回群里时发到那个群', async () => {
    await start({ to: 'group' });
    await chat(12, NINE_PM - 3 * HOUR);
    await run(NINE_PM);
    expect(sent.map((x) => x.to)).toEqual(['-100']);
  });

  it('通知的地方别人也看得到，没确认就不写；确认过再换地方要重新确认', async () => {
    const notifyTo = { type: 'group' as const, id: '-7', name: '管理群' };
    await start();
    await bots.updateBotSettings('t1', (old) => ({ ...old, notifyTo }));
    await chat(12, NINE_PM - 3 * HOUR);
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('确认');
    await settings.saveGroupSettings('t1', '', 'summary', { seenOk: 'group:-7' });
    await run(NINE_PM + 24 * HOUR);
    expect(sent[1]).toMatchObject({ to: '-7' });
    expect(sent[1].text).toContain('爬山');
    await bots.updateBotSettings('t1', (old) => ({ ...old, notifyTo: { ...notifyTo, id: '-8' } }));
    await chat(12, NINE_PM + 25 * HOUR);
    await run(NINE_PM + 48 * HOUR);
    expect(ai.asked).toHaveLength(1);
  });
});

it('邮箱里的 @ 留着，能提到人的都去掉', async () => {
  const { tidy } = await import('@/lib/groups/summary-write');
  const said = tidy('写信给 a.b@c.com，@all x@everyone x@everyone.com x@here x@bob', { sites: [], words: [] });
  expect(said.replace('a.b@c.com', '')).not.toContain('@');
  expect(said).toContain('a.b@c.com');
  for (const x of ['evil.@com/a', 'https:/@/1.2.3.4', 'evil.@@com/a', 'ev@il.c@om/a']) expect(tidy(`看 ${x} 吧`, { sites: [], words: [] }), x).not.toMatch(/evil\.com|1\.2\.3\.4/);
});

describe('写的时候、写好以后反悔', () => {
  const hear = async (text: string) => {
    const { adapterRegistry } = await import('@/core');
    const bot = adapterRegistry.get('telegram')!.getOrCreateBot(TG);
    const reply = vi.spyOn((await import('@/adapters/telegram/bot')).TelegramBot.prototype, 'reply').mockResolvedValue({ success: true });
    const event = { id: 'x', type: 'message', subType: 'group', platform: 'telegram', botId: 't1', timestamp: 1, messageId: 'x', groupId: '-100', sender: { userId: '1' }, content: [{ type: 'text', data: { text } }], rawContent: text, raw: {} } as unknown as MessageEvent;
    await summary.hearForSummary({ bot, event, communityId: '-100', settings: await settings.getGroupSettings('t1', '-100'), botSettings: await bots.getBotSettings('t1') });
    reply.mockRestore();
  };

  it('已经写进小结以后再说“不总结我”，重新写，不带他说过的', async () => {
    await start();
    await chat(320, NINE_PM - 4 * HOUR);
    ai.answer = () => '成员2的秘密';
    await run(NINE_PM - 3 * HOUR);
    expect(ai.asked).toHaveLength(1);
    await hear('不总结我');
    ai.answer = () => '聊了爬山';
    await run(NINE_PM);
    const after = ai.asked.slice(1).map((x) => x.material).join();
    expect(after).not.toContain('秘密');
    expect(after).not.toContain('第1句');
    expect(after).toContain('第0句');
  });

  it('来回改时，一天只能恢复几次，退出永远算数；删小结没删成的，再说一次会补上', async () => {
    await start();
    const store = await import('@/lib/groups/summary-store');
    const members = await import('@/lib/groups/members');
    const out = async () => (await members.getGroupMember({ botId: 't1', communityId: '-100', userId: '1' }))?.noSummary;
    for (let i = 0; i < 3; i++) {
      await hear('不总结我');
      await hear('可以总结我');
      expect(await out()).toBe(false);
    }
    await hear('不总结我');
    const mark = () => store.markOf({ botId: 't1', communityId: '-100', id: '-100' });
    const settled = await mark();
    await hear('可以总结我');
    await hear('不总结我');
    expect(await out()).toBe(true);
    expect(await mark()).toBe(settled);

    const kv = (await import('@/lib/data-layer')).getKvRedis();
    await kv.del('groups:forgotten:t1:-100:1');
    const was = await mark();
    await hear('不总结我');
    const now = await mark();
    expect(now).not.toBe(was);
    await hear('不总结我');
    expect(await mark()).toBe(now);
  });

  it('同一分钟里答应过两种天数，都记着；同一份进度只能占住一次', async () => {
    const store = await import('@/lib/groups/summary-store');
    const place = { botId: 't1', communityId: '-100', id: '-100' };
    await store.addPromise(place, 7, NINE_PM);
    await store.addPromise(place, 30, NINE_PM + 20_000);
    expect((await store.listPromises()).map((x) => x.keepDays).sort((a, b) => a - b)).toEqual([7, 30]);
    const state = { since: 1 };
    await store.saveState(place, state);
    expect(await store.moveState(place, state, { since: 1, sending: 5 })).toBe(true);
    expect(await store.moveState(place, state, { since: 1, sending: 5 })).toBe(false);
  });

  it('正在写的时候删了记录，写完的不存也不发，下一分钟重写', async () => {
    await start();
    await chat(30, NINE_PM - 3 * HOUR);
    const members = await import('@/lib/groups/members');
    let deleting: Promise<void> | undefined;
    ai.answer = () => {
      deleting ??= members.deleteMemberData(TG, '-100', '1');
      return deleting.then(() => '聊了爬山') as never;
    };
    await run(NINE_PM);
    expect(sent).toEqual([]);
    expect(await db.query("SELECT * FROM community_summaries WHERE day < 'a'")).toEqual([]);
    await run(NINE_PM + 60_000);
    expect(sent).toHaveLength(1);
    expect(ai.asked[1].material).not.toContain('第1句');
  });

  it('正在写的时候删了整群的记录或关掉了，都不发', async () => {
    for (const stop of [async () => (await import('@/lib/groups/purge')).deleteCommunityRecords(TG, '-100'), () => settings.saveGroupSettings('t1', '', 'summary', { enabled: false })]) {
      await db.execute('DELETE FROM communities');
      await db.execute('DELETE FROM community_summaries');
      await start();
      await chat(30, NINE_PM - 3 * HOUR);
      ai.answer = () => stop().then(() => '聊了爬山') as never;
      await run(NINE_PM);
      await run(NINE_PM + 60_000);
      expect(sent).toEqual([]);
    }
  });

  it('发到一半程序停了，不再发一遍', async () => {
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    const store = await import('@/lib/groups/summary-store');
    const notice = await import('@/lib/bots/owner-notice');
    const tell = vi.spyOn(notice, 'tellOwner').mockRejectedValue(new Error('stopped'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await run(NINE_PM);
    expect(tell).toHaveBeenCalledTimes(1);
    tell.mockRestore();
    expect((await store.listStates('t1')).get('-100')?.sending).toBe(NINE_PM);
    await run(NINE_PM + 60_000);
    errors.mockRestore();
    expect(sent).toEqual([]);
    const report = await summary.summaryReport(TG);
    expect(report.places).toMatchObject([{ outcome: 'unsent' }]);
    expect(report.recent).toHaveLength(1);
  });

  it('填在表单里的不总结', async () => {
    await start();
    await chat(30, NINE_PM - 3 * HOUR);
    await say('modal:f|手机=138', NINE_PM - HOUR);
    await db.execute("UPDATE messages SET raw_data = ? WHERE content LIKE 'modal:%'", [JSON.stringify({ from: '甲', uid: '1', inForm: true })]);
    await run(NINE_PM);
    expect(ai.asked[0].material).not.toContain('138');
    const { parseInteraction } = await import('@/adapters/discord/interaction');
    expect(parseInteraction('d1', { type: 5, guild_id: 'g1', channel_id: 'c1', data: { custom_id: 'f', components: [] } })).toMatchObject({ inForm: true, groupId: 'c1' });
  });

  it('关掉以后、改成留更久以后，以前答应的天数照样删', async () => {
    const DAY = 24 * HOUR;
    const now = Date.now();
    const { purgeGroups } = await import('@/lib/groups/purge');
    const left = async () => (await db.query<{ content: string }>("SELECT content FROM messages WHERE role = 'user' ORDER BY created_at")).map((r) => r.content);
    await join_('t1', '-100', '爬山群');
    await turnOn('t1', { keepDays: 7 });
    await run(now);
    await say('八天前', now - 8 * DAY);
    await say('六天前', now - 6 * DAY);
    await settings.saveGroupSettings('t1', '', 'summary', { keepDays: 30 });
    await purgeGroups(now);
    expect(await left()).toEqual(['六天前']);
    await run(now + HOUR);
    await settings.saveGroupSettings('t1', '', 'summary', { enabled: false });
    await say('关掉以后', now + 2 * HOUR);
    await purgeGroups(now + 2 * DAY);
    expect(await left()).toEqual(['关掉以后']);
    await purgeGroups(now + 40 * DAY);
    expect(await left()).toEqual(['关掉以后']);
    expect(await db.query("SELECT * FROM community_summaries WHERE day LIKE 'promise:%'")).toEqual([]);
  });
});

describe('改设置和删记录', () => {
  it('发到别处、留得更久时重新说明，别的不说；没说出去以前不发', async () => {
    await start({ keepDays: 7 });
    await chat(12, NINE_PM - 3 * HOUR);
    await settings.saveGroupSettings('t1', '', 'summary', { time: '20:00', keepDays: 7 });
    await settings.saveGroupSettings('t1', '', 'summary', { time: '21:00' });
    await run(NINE_PM - 3 * HOUR + 60_000);
    expect(sent).toEqual([]);
    await settings.saveGroupSettings('t1', '', 'summary', { to: 'group', keepDays: 30 });
    refuse = () => true;
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
    expect((await summary.summaryReport(TG)).places).toMatchObject([{ since: null, tried: true }]);
    refuse = () => false;
    await (await import('@/lib/data-layer')).getKvRedis().del('groups:summary-notice:t1:-100');
    await run(NINE_PM + 60_000);
    expect(sent).toHaveLength(1);
    for (const x of ['设置改了', '发在这里', '30 天']) expect(sent[0].text).toContain(x);
    await run(NINE_PM + 120_000);
    expect(sent[1]).toMatchObject({ to: '-100' });
    expect(ai.asked[0].material).toContain('第0句');
  });

  it('两次检查之间关了又开，也从新的说明重新算起', async () => {
    await start();
    await settings.saveGroupSettings('t1', '', 'summary', { enabled: false });
    await chat(12, NINE_PM - 9 * HOUR);
    await settings.saveGroupSettings('t1', '', 'summary', { enabled: true });
    await run(NINE_PM - 8 * HOUR);
    expect(sent).toHaveLength(1);
    await run(NINE_PM);
    expect(ai.asked).toEqual([]);
  });

  it('去掉的频道马上忘掉进度，别的频道不变', async () => {
    const live = vi.spyOn(await import('@/lib/groups/overview'), 'withLive').mockImplementation((_b, a) => a);
    await join_('d1', 'g1', '工作室');
    for (const id of ['c1', 'c2']) await db.execute('INSERT INTO community_channels (bot_id, channel_id, community_id, name) VALUES (?, ?, ?, ?)', ['d1', id, 'g1', id]);
    await turnOn('d1', { channels: ['c1', 'c2'] });
    await run(NINE_PM - 11 * HOUR);
    await settings.saveGroupSettings('d1', '', 'summary', { channels: ['c2'] });
    expect([...(await (await import('@/lib/groups/summary-store')).listStates('d1')).keys()]).toEqual(['c2']);
    live.mockRestore();
  });

  it('从说明发出去的那一刻算起，发送时说的话不算', async () => {
    const clock = vi.spyOn(Date, 'now');
    const real = performance.timeOrigin + performance.now();
    let late = 0;
    clock.mockImplementation(() => Math.round(real) + late);
    refuse = () => ((late = 60_000), false);
    await start();
    clock.mockRestore();
    expect((await summary.summaryReport(TG)).places[0].since).toBe(NINE_PM - 11 * HOUR + 60_000);
  });

  it('删掉整个群的记录后不重新说明', async () => {
    await start();
    await (await import('@/lib/groups/purge')).deleteCommunityRecords(TG, '-100');
    await run(NINE_PM - HOUR);
    expect(sent).toEqual([]);
  });

  it('到点以后才添加 AI，几分钟内就补上', async () => {
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    ai.has = false;
    await run(NINE_PM);
    await run(NINE_PM + 60_000);
    expect(sent).toHaveLength(1);
    expect((await summary.summaryReport(TG)).places).toMatchObject([{ outcome: 'noAi' }]);
    ai.has = true;
    await run(NINE_PM + 5 * 60_000);
    expect(sent[1].text).toContain('爬山');
  });
});

describe('很多消息', () => {
  it('满 300 条先写一段，到点时合起来；每条只看一遍', async () => {
    await start();
    await chat(320, NINE_PM - 5 * HOUR);
    ai.answer = (_m, system) => (system.includes('记成小结') ? '上午定了爬山' : '聊了什么\n· 爬山');
    await run(NINE_PM - 4 * HOUR);
    expect(ai.asked).toHaveLength(1);
    await run(NINE_PM - 3 * HOUR);
    expect(ai.asked).toHaveLength(1);
    // 一个人占不满一段：3 个人各 60 条
    expect(ai.asked[0].material.match(/成员\d+：/g)).toHaveLength(180);
    await run(NINE_PM);
    expect(ai.asked).toHaveLength(2);
    expect(ai.asked[1].material).toContain('上午定了爬山');
    expect(ai.asked[1].material).toContain('第319句');
    expect(ai.asked[1].material).not.toContain('第299句');
    expect(sent).toHaveLength(1);
  });

  it('一个人说得再多也不发', async () => {
    await start();
    await chat(320, NINE_PM - 4 * HOUR, { uid: '1' });
    await run(NINE_PM - 3 * HOUR);
    expect(ai.asked).toHaveLength(1);
    await run(NINE_PM);
    expect(ai.asked).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it('两段正好断在同一毫秒的几条中间时，一条也不漏', async () => {
    await start();
    await chat(298, NINE_PM - 5 * HOUR);
    for (const x of ['甲', '乙', '丙', '丁']) await say(`同时${x}`, NINE_PM - 4 * HOUR, { uid: `new${x}` });
    await run(NINE_PM);
    expect(ai.asked).toHaveLength(2);
    expect(ai.asked[0].material).not.toContain('同时');
    for (const x of ['甲', '乙', '丙', '丁']) expect(ai.asked[1].material).toContain(`同时${x}`);
  });

  it('到点时补写的小结也算进一天的次数，用完了只看最后一段', async () => {
    await start();
    await chat(700, NINE_PM - 5 * HOUR);
    const kv = (await import('@/lib/data-layer')).getKvRedis();
    const key = `groups:summary-rolls:t1:${Math.floor(NINE_PM / (24 * HOUR))}`;
    await kv.set(key, 99);
    await run(NINE_PM);
    expect(Number(await kv.get(key))).toBe(100);
    expect(ai.asked).toHaveLength(2);
    expect(ai.asked[1].material).toContain('第699句');
    expect(sent[0].text).toContain('中间有一部分没有看');
  });
});

describe('做不成', () => {
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  it('没发出去时用写好的再发，不再让 AI 写；一直不行就不发了，页面上能看', async () => {
    const warn = quiet();
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    refuse = () => true;
    const kv = (await import('@/lib/data-layer')).getKvRedis();
    for (let i = 0; i < 4; i++) {
      await run(NINE_PM + i * 60_000);
      await kv.del(`groups:summary:t1:-100:${NINE_PM}:wait`);
    }
    warn.mockRestore();
    expect(ai.asked).toHaveLength(1);
    expect(await summary.summaryReport(TG)).toMatchObject({ places: [{ outcome: 'unsent' }], recent: [{}] });
  });

  it('额度用完时告诉主人一次，有额度后接着写漏掉的', async () => {
    const warn = quiet();
    const { FlowRateError } = await import('@/core/flow/flow-rate');
    await start();
    await chat(12, NINE_PM - 3 * HOUR);
    ai.answer = () => {
      throw new FlowRateError('额度不够');
    };
    const kv = (await import('@/lib/data-layer')).getKvRedis();
    for (let i = 0; i < 5; i++) {
      await run(NINE_PM + i * 60_000);
      await kv.del(`groups:summary:t1:-100:${NINE_PM}:wait`);
    }
    warn.mockRestore();
    expect(ai.asked).toHaveLength(3);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('额度');
    ai.answer = () => '聊了什么\n· 爬山';
    await run(NINE_PM + 24 * HOUR);
    expect(sent[1].text).toContain('爬山');
    expect(ai.asked[3].material).toContain('第0句');
  });
});

describe('不总结我', () => {
  const event = (text: string) =>
    ({ id: `e${++n}`, type: 'message', subType: 'group', platform: 'telegram', botId: 't1', timestamp: Date.now(), messageId: String(n), groupId: '-100', sender: { userId: '1', nickname: '小李' }, content: [{ type: 'text', data: { text } }], rawContent: text, raw: {} }) as unknown as MessageEvent;
  it('认得几种说法，别的话不算', async () => {
    const { wishOf } = await import('@/lib/groups/summary-write');
    for (const x of ['不总结我', '@小管家 不要总结我。', '别总结我了', '不 总 结 我', "Don’t summarize me", "please don't summarise me"]) expect(wishOf(x), x).toBe('stop');
    for (const x of ['可以总结我', '请继续总结我', 'you can summarize me']) expect(wishOf(x), x).toBe('resume');
    for (const x of ['他说不总结我就走了', '总结我们的进度', '不总结', '不总结我们的会']) expect(wishOf(x), x).toBeNull();
  });

  it('说了以后跳过他的话，改主意了能回来', async () => {
    await start();
    const { adapterRegistry } = await import('@/core');
    const bot = adapterRegistry.get('telegram')!.getOrCreateBot(TG);
    const replies: string[] = [];
    const { TelegramBot } = await import('@/adapters/telegram/bot');
    const reply = vi.spyOn(TelegramBot.prototype, 'reply').mockImplementation(async (_e, m) => {
      replies.push(String(m[0].data.text));
      return { success: true };
    });
    const hear = async (text: string) => summary.hearForSummary({ bot, event: event(text), communityId: '-100', settings: await settings.getGroupSettings('t1', '-100'), botSettings: await bots.getBotSettings('t1') });
    expect(await hear('今天吃什么')).toBe(false);
    expect(await hear('可以总结我')).toBe(false);
    expect(await hear('不总结我')).toBe(true);
    expect(await hear('不总结我')).toBe(true);
    expect(replies).toHaveLength(1);
    await chat(30, NINE_PM - 3 * HOUR);
    await say('秘密', NINE_PM - HOUR, { uid: '1' });
    await run(NINE_PM);
    expect(ai.asked[0].material).not.toContain('秘密');
    expect(ai.asked[0].material.match(/成员\d+：/g)).toHaveLength(20);
    expect(await hear('可以总结我')).toBe(true);
    // 回来以前说的还是不能总结
    const until = (await (await import('@/lib/groups/members')).listNoSummary('t1', '-100')).get('1')!;
    expect(Math.abs(until - Date.now())).toBeLessThan(2000);
    await db.execute('UPDATE community_members SET no_summary = ?', [-Math.ceil((NINE_PM + 2 * HOUR) / 1000)]);
    await say('离开时说的', NINE_PM + HOUR, { uid: '1' });
    await say('回来以后说的', NINE_PM + 3 * HOUR, { uid: '1' });
    await chat(12, NINE_PM + 4 * HOUR);
    await run(NINE_PM + 24 * HOUR);
    expect(ai.asked[1].material).not.toContain('离开时说的');
    expect(ai.asked[1].material).toContain('回来以后说的');
    reply.mockRestore();
  });

  it('删掉一个人的数据后，不再发一遍说明，剩下的话照样总结', async () => {
    await start();
    await chat(30, NINE_PM - 3 * HOUR);
    await (await import('@/lib/groups/members')).deleteMemberData(TG, '-100', '1');
    await run(NINE_PM);
    expect(sent.map((x) => x.to)).toEqual(['99']);
    expect(ai.asked[0].material.match(/成员\d+：/g)).toHaveLength(20);
  });
});

describe('Discord', () => {
  it('没选频道不写；选了的各写一段，发回去也只发到自己的频道', async () => {
    const overview = await import('@/lib/groups/overview');
    const live = vi.spyOn(overview, 'withLive').mockImplementation((_b, a) => a);
    await join_('d1', 'g1', '工作室');
    for (const [id, name] of [['c1', '闲聊'], ['c2', '管理']]) await db.execute('INSERT INTO community_channels (bot_id, channel_id, community_id, name) VALUES (?, ?, ?, ?)', ['d1', id, 'g1', name]);
    await turnOn('d1');
    await run(NINE_PM - 11 * HOUR);
    expect(sent).toEqual([]);
    await settings.saveGroupSettings('d1', '', 'summary', { channels: ['c1'] });
    await run(NINE_PM - 10 * HOUR);
    expect(sent.map((x) => x.to)).toEqual(['c1']);
    await chat(12, NINE_PM - 3 * HOUR, { peer: 'c1', bot: DC });
    await chat(12, NINE_PM - 3 * HOUR, { peer: 'c2', bot: DC });
    await run(NINE_PM);
    expect(ai.asked).toHaveLength(1);
    expect(sent[1].to).toBe('99');
    expect(sent[1].text).toContain('#闲聊');
    await settings.saveGroupSettings('d1', '', 'summary', { channels: ['c1', 'c2'], to: 'group' });
    await run(NINE_PM + HOUR);
    await chat(12, NINE_PM + 2 * HOUR, { peer: 'c1', bot: DC });
    await chat(12, NINE_PM + 2 * HOUR, { peer: 'c2', bot: DC });
    ai.answer = (m) => `聊了什么\n· 第${ai.asked.length}份${m.length}`;
    sent.length = 0;
    await run(NINE_PM + 24 * HOUR);
    expect(sent.map((x) => x.to).sort()).toEqual(['c1', 'c2']);
    live.mockRestore();
  });

  it('分成几条发给主人时，重试只发没送到的', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const live = vi.spyOn(await import('@/lib/groups/overview'), 'withLive').mockImplementation((_b, a) => a);
    await join_('d1', 'g1', '工作室');
    const channels = ['c1', 'c2', 'c3'];
    for (const id of channels) await db.execute('INSERT INTO community_channels (bot_id, channel_id, community_id, name) VALUES (?, ?, ?, ?)', ['d1', id, 'g1', id]);
    await turnOn('d1', { channels });
    await run(NINE_PM - 11 * HOUR);
    for (const peer of channels) await chat(12, NINE_PM - 3 * HOUR, { peer, bot: DC });
    ai.answer = () => '长'.repeat(880);
    sent.length = 0;
    let tried = 0;
    refuse = () => ++tried === 2;
    await run(NINE_PM);
    expect(sent).toHaveLength(2);
    await (await import('@/lib/data-layer')).getKvRedis().del(`groups:summary:d1:g1:${NINE_PM}:wait`);
    await run(NINE_PM + 60_000);
    expect(sent.map((x) => /#.*(c\d)/.exec(x.text)![1])).toEqual(['c1', 'c3', 'c2']);
    expect(ai.asked).toHaveLength(3);
    live.mockRestore();
    warn.mockRestore();
  });
});
