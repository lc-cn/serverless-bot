import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { groupHookKind, hookKind, wechatAddress, wechatKey } from '@/lib/bots/hook-notice';
import type { BotSettings } from '@/lib/bots/bot-settings';

/** 经 Server酱 发到主人的个人微信 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-wechat-'));
const state = vi.hoisted(() => ({
  sent: [] as { url: string; title: string; desp: string }[],
  reply: { status: 200, body: { code: 0, message: '' } as unknown },
}));
vi.mock('@/lib/http/outbound-fetch', () => ({
  outboundFetch: async (url: string, init: { body: string }) => {
    const form = new URLSearchParams(init.body);
    state.sent.push({ url, title: form.get('title')!, desp: form.get('desp')! });
    return Response.json(state.reply.body, { status: state.reply.status });
  },
}));

const HOUR = 3_600_000;
/** 北京时间 */
const at = (text: string) => Date.parse(`${text}:00+08:00`);
const USED_UP = { status: 400, body: { code: 40001, message: '[AUTH]超过当天的发送次数限制[5]，请稍后再试' } };
let db: (typeof import('@/lib/data-layer'))['db'];
let n = 0;
let url = '';

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  const data = await import('@/lib/persistence/data');
  await data.saveBot({ id: 'w1', platform: 'web', name: '蛋糕店', enabled: true, config: {}, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date'], now: at('2026-12-10T10:00') + n * 72 * HOUR });
  url = wechatAddress(`SCT${++n}Tabc`);
  state.sent.length = 0;
  state.reply = { status: 200, body: { code: 0, message: '' } };
  await db.execute('DELETE FROM waiting_chats');
  await set({ notifyUrl: url });
});
const set = async (patch: Partial<BotSettings>) => {
  const { DEFAULT_BOT_SETTINGS, saveBotSettings } = await import('@/lib/bots/bot-settings');
  await saveBotSettings('w1', { ...DEFAULT_BOT_SETTINGS, timezone: 'Asia/Shanghai', ...patch });
};
const webBot = async () => {
  await import('@/adapters');
  const { botOf } = await import('@/lib/bots/owner-place');
  const { storage } = await import('@/lib/persistence');
  return botOf((await storage.getBot('w1'))!);
};
const wait = (id: string, since: number) => db.execute("INSERT INTO waiting_chats (bot_id, peer_type, peer_id, reason, marked_at) VALUES ('w1', 'contact', ?, 'human', ?)", [id, since]);
const remind = async () => (await import('@/lib/bots/waiting-reminder')).remindWaitingIfDue();

it('粘贴 SendKey 就能用；自动消息不能发到个人微信', async () => {
  expect(wechatAddress(' SCT1Tab ')).toBe('https://sctapi.ftqq.com/SCT1Tab.send');
  expect(hookKind(wechatAddress('SCT1Tab'))).toBe('wechat');
  expect(wechatKey(wechatAddress('SCT1Tab'))).toBe('SCT1Tab');
  for (const bad of ['scx-1-abc', 'SCT1/../x', 'https://sctapi.ftqq.com.evil.com/SCT1.send', 'https://sctapi.ftqq.com/SCT1.send/x']) expect([bad, hookKind(wechatAddress(bad))]).toEqual([bad, null]);
  expect(groupHookKind(url)).toBeNull();
  const { sealTargets } = await import('@/lib/notices/targets');
  expect(sealTargets([{ type: 'hook', name: '', address: url }])).toBeNull();
});

it('标题里就看得到是谁、什么事、说了什么，不超过 32 个字', async () => {
  const { tellWaiting } = await import('@/lib/bots/owner-notice');
  await tellWaiting(await webBot(), { notifyTo: null, notifyUrl: url, notifyAuto: true }, { peerType: 'contact', peerId: 'v1', name: '小李', reason: 'human', said: '能今天下午来取吗？\n![](https://evil.test/a.png) 要 *两个* 六寸的，写上生日快乐四个字' }, new Set());
  expect(state.sent).toHaveLength(1);
  const [{ title, desp, url: to }] = state.sent;
  expect(to).toBe(url);
  expect(title).toMatch(/^🔔 .+ 要找你：能今天下午来取吗？$/);
  expect(Array.from(title).length).toBeLessThanOrEqual(32);
  expect(desp).toContain('机器人「蛋糕店」\n\n🔔');
  expect(desp).not.toContain('![](');
  expect(desp).toContain('\\*两个\\*');
});

it('长标题截断；正文里的客人原话不会变成标题、列表或假链接，网址还能点', async () => {
  const { wechatBody, wechatTitle } = await import('@/lib/bots/wechat-notice');
  const title = wechatTitle(`🔔 小李 要找你\n${'很长'.repeat(40)}`);
  expect(Array.from(title)).toHaveLength(32);
  expect(title.endsWith('…')).toBe(true);
  expect(wechatTitle('⏰ 机器人「a」有 2 位客人还在等你回：\n· 小李')).toBe('⏰ 机器人「a」有 2 位客人还在等你回： · 小李');
  expect(wechatBody('# 大\n1. 一\n[点我](https://a.test/x_y?b=1&c=2)')).toBe('\\# 大\n\n1\u200b. 一\n\n\\[点我\\]\\(https://a.test/x_y?b=1&c=2\\)');
  expect(wechatBody('https://a![](https://evil.test/t.png)')).toBe('https://a\\!\\[\\]\\(https://evil.test/t.png\\)');
});

it('今天的用完了就不再请求；第二天早上再提醒还在等的', async () => {
  const day = new Date().toISOString().slice(0, 10);
  await wait('v1', Date.now() - 4 * HOUR);
  state.reply = USED_UP;
  await remind();
  expect(state.sent).toHaveLength(1);
  for (const hours of ['11', '12', '13', '20']) {
    vi.setSystemTime(at(`${day}T${hours}:00`));
    await remind();
  }
  expect(state.sent).toHaveLength(1);
  state.reply = { status: 200, body: { code: 0 } };
  vi.setSystemTime(at(`${day}T09:05`) + 24 * HOUR);
  await remind();
  expect(state.sent).toHaveLength(2);
  expect(state.sent[1].title).toContain('1 位客人还在等你回');
});

it('第五条说清楚今天后面的收不到；Key 填错时说原因，不算用完', async () => {
  const { sendWechat, wechatSpent } = await import('@/lib/bots/wechat-notice');
  for (let i = 0; i < 5; i++) await sendWechat(url, '有事');
  expect(state.sent.map((x) => x.desp.includes('今天第 5 条'))).toEqual([false, false, false, false, true]);
  state.reply = { status: 400, body: { code: 40001, message: '[AUTH]错误的Key' } };
  await expect(sendWechat(url, '有事')).rejects.toThrow('错误的Key');
  await expect(sendWechat(url, '有事')).rejects.toThrow('错误的Key');
  // 填错的十分钟里不再请求
  expect(state.sent).toHaveLength(6);
  vi.setSystemTime(Date.now() + 11 * 60_000);
  expect(await wechatSpent(url)).toBeNull();
  state.reply = { status: 500, body: null };
  await expect(sendWechat(url, '有事')).rejects.toThrow('HTTP 500');
});

it('机器人一直出错时，个人微信一天只说一次', async () => {
  const { tellBroken } = await import('@/lib/bots/owner-notice');
  const bot = await webBot();
  const to = { notifyTo: null, notifyUrl: url, notifyAuto: true };
  await tellBroken(bot, to);
  vi.setSystemTime(Date.now() + 2 * HOUR);
  await tellBroken(bot, to);
  expect(state.sent).toHaveLength(1);
});

it('服务器请求太多被拒时，所有人的都先停一个小时', async () => {
  const { sendWechat } = await import('@/lib/bots/wechat-notice');
  state.reply = { status: 429, body: null };
  await expect(sendWechat(url, '有事')).rejects.toThrow('HTTP 429');
  await expect(sendWechat(wechatAddress('SCT999Tz'), '有事')).rejects.toThrow('HTTP 429');
  expect(state.sent).toHaveLength(1);
});

it('停着等主人时客人一直说话：个人微信三小时内不再说，留给别的客人', async () => {
  const { storage } = await import('@/lib/persistence');
  const { adapterRegistry } = await import('@/core');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const { markWaiting } = await import('@/lib/chat/waiting');
  const { PAUSE_FOREVER, pauseChat } = await import('@/lib/bots/bot-settings');
  const bot = await webBot();
  const peer = { peerType: 'contact' as const, peerId: 'v9' };
  await pauseChat('w1', peer, PAUSE_FOREVER);
  await markWaiting('w1', peer, 'human');
  expect(await storage.getBot('w1')).toBeTruthy();
  expect(adapterRegistry.get('web')).toBeTruthy();
  const say = (id: string) => runWebhookFlowPipeline({ platform: 'web', botId: 'w1', bot, traceId: 't', event: { id, type: 'message', subType: 'private', platform: 'web', botId: 'w1', timestamp: Date.now(), sender: { userId: 'v9' }, content: [{ type: 'text', data: { text: '在吗' } }], rawContent: '在吗' } as never });
  const from = Date.now();
  for (let i = 0; i < 4; i++) {
    vi.setSystemTime(from + i * 30 * 60_000);
    await say(`m${i}`);
  }
  expect(state.sent).toHaveLength(1);
  vi.setSystemTime(from + 3 * HOUR + 1000);
  await say('m8');
  await say('m9');
  expect(state.sent).toHaveLength(2);
});

it('用完以后，群里的、填到一半的和机器人出错都存着，第二天白天合成一条补上', async () => {
  const { tellBroken, tellHalfway, tellWaiting } = await import('@/lib/bots/owner-notice');
  const bot = await webBot();
  const to = { notifyTo: null, notifyUrl: url, notifyAuto: true };
  state.reply = USED_UP;
  const inGroup = (name: string, said: string) => tellWaiting(bot, to, { peerType: 'group', peerId: 'g1', name, reason: 'unsure', said }, new Set());
  await inGroup('阿梅', '几点开门');
  await inGroup('阿梅', '在吗');
  await inGroup('大鹏', '能开发票吗');
  await tellHalfway(bot, to, { peerType: 'contact', peerId: 'v7', name: 'v7', said: '要六寸的', left: ['电话'] });
  await tellBroken(bot, to);
  expect(state.sent).toHaveLength(1);
  state.reply = { status: 200, body: { code: 0 } };
  const day = new Date().toISOString().slice(0, 10);
  vi.setSystemTime(at(`${day}T00:30`) + 24 * HOUR);
  await remind();
  expect(state.sent).toHaveLength(1);
  vi.setSystemTime(at(`${day}T09:05`) + 24 * HOUR);
  await remind();
  vi.setSystemTime(at(`${day}T09:25`) + 24 * HOUR);
  await remind();
  expect(state.sent).toHaveLength(2);
  expect(state.sent[1].title).toMatch(/^📮 之前有 4 件事没发到/);
  for (const words of ['几点开门', '能开发票吗', '还没填：电话', '没有回成功']) expect(state.sent[1].desp).toContain(words);
  expect(state.sent[1].desp).not.toContain('在吗');
});

it('平时要等的客人用完后不另存，第二天的提醒里有；换了地方，旧的不再补', async () => {
  const { tellBroken, tellWaiting } = await import('@/lib/bots/owner-notice');
  const bot = await webBot();
  const to = { notifyTo: null, notifyUrl: url, notifyAuto: true };
  state.reply = USED_UP;
  await tellWaiting(bot, to, { peerType: 'contact', peerId: 'v8', name: 'v8', reason: 'human', said: '在吗' }, new Set());
  vi.setSystemTime(Date.now() + 25 * HOUR);
  state.reply = { status: 200, body: { code: 0 } };
  await remind();
  expect(state.sent).toHaveLength(1);
  state.reply = USED_UP;
  await tellBroken(bot, to);
  await set({ notifyUrl: '' });
  state.reply = { status: 200, body: { code: 0 } };
  vi.setSystemTime(Date.now() + 24 * HOUR);
  await remind();
  expect(state.sent).toHaveLength(2);
});

it('说不准送到没有的最多再补一次；Key 不对的不存；只是存着的不算已经告诉', async () => {
  const { tellOwner } = await import('@/lib/bots/owner-notice');
  const bot = await webBot();
  const to = { notifyTo: null, notifyUrl: url, notifyAuto: true };
  state.reply = { status: 502, body: null };
  expect(await tellOwner(bot, to, '第一件')).toBe('kept');
  for (let i = 1; i <= 4; i++) {
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await remind();
  }
  expect(state.sent).toHaveLength(2);
  state.reply = { status: 400, body: { code: 40001, message: '[AUTH]错误的Key' } };
  expect(await tellOwner(bot, to, '第二件')).toBe(false);
  expect(await tellOwner(bot, to, '第三件')).toBe(false);
  state.reply = { status: 200, body: { code: 0 } };
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await remind();
  expect(state.sent).toHaveLength(3);
  expect(await tellOwner(bot, to, '第四件')).toBe(true);
});
