import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from '@/core/bot';
import type { BotEvent, MessageEvent } from '@/types';

/** 群管理的共用部分：设置、成员、处理记录、发送前检查、流水线里的接入点、接口的权限 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-groups-'));
const state = vi.hoisted(() => ({
  user: 'owner',
  work: [] as Promise<unknown>[],
  guard: vi.fn(async (_ctx: unknown) => false),
  greet: vi.fn(async (_ctx: unknown) => true),
  join: vi.fn(async (_ctx: unknown) => true),
  hear: vi.fn(async (_ctx: unknown) => false),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void state.work.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: state.user, permissions: ['bots:read', 'bots:create', 'bots:update', 'bots:delete'] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/groups/cleanup-settings', async (original) => ({ ...(await original<object>()), CLEANUP_READY: true }));
vi.mock('@/lib/groups/welcome-settings', async (original) => ({ ...(await original<object>()), WELCOME_READY: true }));
vi.mock('@/lib/groups/summary-settings', async (original) => ({ ...(await original<object>()), SUMMARY_READY: true }));
vi.mock('@/lib/groups/guard', () => ({ guardMessage: state.guard, breaksRules: () => false }));
vi.mock('@/lib/groups/welcome', () => ({ greetNewcomer: state.greet, handleJoinRequest: state.join, hearAnswer: async () => false }));
vi.mock('@/lib/groups/summary', () => ({ hearForSummary: state.hear, sendSummariesIfDue: async () => undefined }));

vi.mock('@/lib/http/platform-fetch', () => ({
  platformFetch: async (url: string, init?: RequestInit) => {
    const method = String(url).split('/').pop()!.split('?')[0];
    calls.push({ method, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return Response.json({ ok: true, result: answer(method) });
  },
}));

const BOT = 'g-bot';
const GROUP = '-100';
const config = (id: string, ownerId: string, platform = 'telegram') => ({ id, name: '小管家', platform, enabled: true, config: { accessToken: '1:x', token: '1:x' }, ownerId, createdAt: 1, updatedAt: 1 });
let db: typeof import('@/lib/data-layer').db;
let calls: { method: string; body: Record<string, unknown> }[] = [];
let answer: (method: string) => unknown = () => ({ message_id: 9 });

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['owner', 'stranger', 'mate']) await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']);
  const { saveBot } = await import('@/lib/persistence/data');
  await saveBot(config(BOT, 'owner'));
  await saveBot(config('q-bot', 'owner', 'qq'));
  await (await import('@/lib/bots/members')).addMember(BOT, 'mate');
  await import('@/adapters');
});
beforeEach(async () => {
  state.user = 'owner';
  state.work = [];
  calls = [];
  answer = () => ({ message_id: 9 });
  for (const f of [state.guard, state.greet, state.join, state.hear]) f.mockClear();
  state.guard.mockResolvedValue(false);
  for (const t of ['communities', 'community_channels', 'community_settings', 'community_members', 'community_actions', 'community_summaries', 'messages', 'bot_settings', 'bot_canvases']) await db.execute(`DELETE FROM ${t}`);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const settings = () => import('@/lib/groups/settings');
const communities = () => import('@/lib/groups/communities');
const members = () => import('@/lib/groups/members');
const actions = () => import('@/lib/groups/actions');
const who = { botId: BOT, communityId: GROUP, userId: '7', name: '小李' };
const sql = (text: string, values: (string | number)[] = []) => db.query<Record<string, unknown>>(text, values);
const addCommunity = (id = GROUP, botId = BOT) => db.execute('INSERT INTO communities (bot_id, community_id, name, active, created_at) VALUES (?, ?, ?, 1, 1)', [botId, id, '客户群']);
const liveBot = async () => {
  const { adapterRegistry } = await import('@/core');
  return adapterRegistry.get('telegram')!.getOrCreateBot(config(BOT, 'owner'));
};
let n = 0;
const said = (text: string, more: Partial<MessageEvent> = {}): MessageEvent => ({
  id: `update:${++n}`, type: 'message', subType: 'group', platform: 'telegram', botId: BOT, timestamp: Date.now(), messageId: String(n), groupId: GROUP, groupName: '客户群',
  sender: { userId: '7', nickname: '小李', role: 'normal' }, content: [{ type: 'text', data: { text } }], rawContent: text, raw: {}, ...more,
}) as MessageEvent;
const run = async (event: BotEvent) => {
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  return runWebhookFlowPipeline({ platform: 'telegram', botId: BOT, event, bot: await liveBot(), traceId: 't' });
};
const stored = async () => (await sql("SELECT content FROM messages WHERE role = 'user' ORDER BY id")).map((r) => r.content);

describe('设置', () => {
  it('个别群只盖住改过的项，共用的改了照样跟着变', async () => {
    const s = await settings();
    await s.saveGroupSettings(BOT, '', 'cleanup', { enabled: true, words: ['甲'] });
    await s.saveGroupSettings(BOT, GROUP, 'cleanup', { flood: false });
    expect((await s.getGroupSettings(BOT, GROUP)).cleanup).toMatchObject({ enabled: true, words: ['甲'], flood: false });
    await s.saveGroupSettings(BOT, '', 'cleanup', { words: ['乙'] });
    expect((await s.getGroupSettings(BOT, GROUP)).cleanup).toMatchObject({ words: ['乙'], flood: false });
    expect((await s.listGroupSettings(BOT)).own).toMatchObject([{ communityId: GROUP, changed: { cleanup: ['flood'] } }]);
    await s.saveGroupSettings(BOT, GROUP, 'cleanup', null);
    expect(await sql('SELECT * FROM community_settings WHERE community_id = ?', [GROUP])).toEqual([]);
    expect((await s.getGroupSettings(BOT, GROUP)).cleanup.flood).toBe(true);
  });

  it('哪一层坏了，那张卡片都当成关着，别的卡片不受影响', async () => {
    const { resolveSettings } = await settings();
    const on = JSON.stringify({ cleanup: { enabled: true }, welcome: { enabled: true } });
    expect(resolveSettings(on).cleanup.enabled).toBe(true);
    for (const bad of ['{', 'null', '[]', JSON.stringify({ cleanup: { words: '不是列表' } })]) expect(resolveSettings(on, bad).cleanup.enabled).toBe(false);
    expect(resolveSettings(on, JSON.stringify({ cleanup: { words: 1 } })).welcome.enabled).toBe(true);
    expect(resolveSettings('{').cleanup.enabled).toBe(false);
  });

  it('同时改两张卡片，都留得住', async () => {
    const s = await settings();
    await Promise.all([s.saveGroupSettings(BOT, '', 'cleanup', { enabled: true }), s.saveGroupSettings(BOT, '', 'welcome', { enabled: true }), s.saveGroupSettings(BOT, '', 'summary', { keepDays: 7 })]);
    expect(await s.getGroupSettings(BOT)).toMatchObject({ cleanup: { enabled: true }, welcome: { enabled: true }, summary: { keepDays: 7 } });
  });

  it('uses 认不出的去掉，不影响别的设置', async () => {
    const { parseRow } = await import('@/lib/bots/bot-settings');
    expect(parseRow({ settings_json: JSON.stringify({ uses: ['groups', 'later', 3], welcome: '你好' }) })).toMatchObject({ uses: ['groups'], welcome: '你好' });
    expect(parseRow({ settings_json: JSON.stringify({ uses: 'x', welcome: '你好' }) })).toMatchObject({ uses: [], welcome: '你好' });
  });
});

describe('群', () => {
  it('收到消息就记下；被移出后迟到的旧消息不算回来，再拉进来才算', async () => {
    const { noteCommunity, listCommunities } = await communities();
    const bot = await liveBot();
    const own = (ownStatus: unknown, timestamp: number) => ({ id: `u${timestamp}`, type: 'notice', subType: 'custom', platform: 'telegram', botId: BOT, timestamp, groupId: GROUP, groupName: '客户群', sender: { userId: '7' }, raw: {}, recordOnly: true, ownStatus }) as unknown as BotEvent;
    await noteCommunity(bot, said('在吗', { timestamp: 1000 }));
    expect(await listCommunities(BOT)).toMatchObject([{ id: GROUP, name: '客户群', active: true }]);
    await noteCommunity(bot, own('removed', 5000));
    await noteCommunity(bot, said('迟到的', { timestamp: 4000 }));
    expect(await listCommunities(BOT)).toEqual([]);
    await noteCommunity(bot, own('added', 6000));
    expect(await listCommunities(BOT)).toHaveLength(1);
    await noteCommunity(bot, own({ movedTo: '-200' }, 7000));
    expect((await listCommunities(BOT)).map((c) => c.id)).toEqual(['-200']);
  });

  it('普通群升级：聊天、次数、已经正式开始都跟过去，新编号的消息先到也一样', async () => {
    const { noteCommunity, getCommunity, setLive } = await communities();
    const m = await members();
    const bot = await liveBot();
    await run(said('升级前'));
    await noteCommunity(bot, said('升级前'));
    await setLive(BOT, GROUP, true);
    await m.addStrike(who);
    await m.setTrusted({ ...who, userId: '8' }, true);
    await m.noteJoined({ ...who, communityId: '-200' }, 1);
    await noteCommunity(bot, said('先到的', { groupId: '-200' }));
    await noteCommunity(bot, { id: 'm', type: 'notice', subType: 'custom', platform: 'telegram', botId: BOT, timestamp: 1, groupId: GROUP, sender: { userId: '7' }, raw: {}, ownStatus: { movedTo: '-200' } } as unknown as BotEvent);
    expect(await getCommunity(BOT, GROUP)).toBeNull();
    expect((await getCommunity(BOT, '-200'))?.liveAt).toEqual(expect.any(Number));
    expect((await m.getGroupMember({ ...who, communityId: '-200' }))?.strikes).toBe(1);
    expect((await m.listTrusted(BOT, '-200')).map((x) => x.userId)).toEqual(['8']);
    const { getEventLogs } = await import('@/lib/kv/kv-logs');
    expect((await getEventLogs('telegram', BOT)).filter((x) => x.summary?.text === '升级前').map((x) => x.groupId)).toEqual(['-200']);
    expect(await sql('SELECT DISTINCT peer_id FROM messages')).toEqual([{ peer_id: '-200' }]);
  });

  it('群名、人名不知道时，通知、页面、会话里是同一种叫法，不出现整串编号', async () => {
    const { groupLabel, memberLabel, unnamedGroup } = await import('@/lib/groups/label');
    for (const [locale, zh] of [['zh-CN', true], ['en', false]] as const) {
      const { Api } = JSON.parse(readFileSync(`src/messages/${locale}.json`, 'utf8'));
      const fill = (text: string) => text.replace('{tail}', 'UP2A');
      for (const platform of ['qq', 'telegram']) expect(unnamedGroup(platform, 'QQGRO_UP2A', zh)).toBe(fill(Api.unnamed.group[platform]));
      expect(unnamedGroup('discord', 'X_UP2A', zh, 'channel')).toBe(fill(Api.unnamed.group.discord));
      for (const platform of ['qq', 'telegram', 'discord']) expect(memberLabel(platform, { id: 'X_UP2A' }, zh)).toBe(fill(Api.unnamed.contact[platform]));
    }
    expect(groupLabel('qq', { id: 'A_UP2A', name: '' }, true)).toBe('QQ 群 · UP2A');
    expect(groupLabel('discord', { id: '1234567', name: '1234567' }, true)).toBe('Discord 服务器 · 4567');
    expect(groupLabel('qq', { id: 'A', name: '客户@群' }, true)).toBe('客户 群');
  });

  it('QQ 没说能不能收到全部群消息：收到一条就算能，改了范围重新等', async () => {
    const { noteCommunity, getCommunity, noteLeft } = await communities();
    const { recheckAccess } = await import('@/lib/groups/access');
    const unknown = { state: 'unknown', can: {} };
    const look = vi.fn(async () => unknown as unknown);
    const sendMessage = vi.fn(async () => ({ success: true }));
    const bot = { id: BOT, name: '机器人', platform: 'qq', checkAccess: look, sendMessage } as unknown as Bot;
    const note = async (t: string, more = {}) => {
      await noteCommunity(bot, { id: t, type: 'message', subType: 'group', platform: 'qq', botId: BOT, timestamp: Date.now(), groupId: 'QG', sender: { userId: '1' }, content: [], rawContent: '', messageId: t, raw: { t, d: {} }, ...more } as unknown as BotEvent);
      await Promise.all(state.work);
    };
    const scopeChanged = () => note('GROUP_BOT_RECV_SCOPE_CHANGE', { type: 'notice', subType: 'custom', ownStatus: 'changed' });
    const hear = async () => (await getCommunity(BOT, 'QG'))?.access?.can.hear;
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: true });
    await (await import('@/lib/bots/bot-settings')).updateBotSettings(BOT, (old) => ({ ...old, notifyTo: { type: 'private', id: '1', name: '老板' } }));
    await note('GROUP_AT_MESSAGE_CREATE');
    expect(await hear()).toBeUndefined();
    await note('GROUP_MESSAGE_CREATE');
    expect(await hear()).toBe(true);
    await recheckAccess(bot, 'QG');
    expect(await hear()).toBe(true);
    // 第一次查到的就没有权限，不是刚丢的
    look.mockResolvedValueOnce({ state: 'in', can: { delete: false, mute: false } });
    await scopeChanged();
    expect(await hear()).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    // 正在查的时候来了一条，不能被盖掉
    let done!: (x: unknown) => void;
    look.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    const checking = recheckAccess(bot, 'QG');
    await vi.waitFor(() => expect(look).toHaveBeenCalledTimes(3));
    const heard = note('GROUP_MESSAGE_CREATE');
    done(unknown);
    await Promise.all([checking, heard]);
    expect(await hear()).toBe(true);
    await noteLeft(BOT, 'QG');
    expect((await getCommunity(BOT, 'QG'))?.access).toBeNull();
  });

  it('迎接新人只要求打开了的那一半的权限', async () => {
    const { needsOf, CARD_DEFAULTS } = await import('@/lib/groups/cards');
    const needs = (platform: string, greet: boolean, review: boolean) => needsOf(platform, 'welcome', { ...CARD_DEFAULTS, welcome: { ...CARD_DEFAULTS.welcome, greet, review } });
    for (const platform of ['qq', 'telegram']) {
      expect(needs(platform, true, false)).toEqual({ must: ['speak'], nice: [] });
      expect(needs(platform, true, true)).toEqual({ must: ['speak'], nice: ['approve'] });
      expect(needs(platform, false, true)).toEqual({ must: ['approve'], nice: [] });
    }
    expect(needs('discord', true, true)).toEqual({ must: ['join', 'speak'], nice: [] });
  });

  it('少了审批的权限，开了审批才告诉主人', async () => {
    const { recheckAccess } = await import('@/lib/groups/access');
    await addCommunity();
    await (await settings()).saveGroupSettings(BOT, '', 'welcome', { enabled: true });
    await (await import('@/lib/bots/bot-settings')).updateBotSettings(BOT, (old) => ({ ...old, notifyTo: { type: 'private', id: '1', name: '老板' } }));
    let rights = true;
    answer = (method) => (method === 'getChat' ? { type: 'supergroup' } : method === 'getChatMember' ? { status: 'administrator', can_invite_users: rights } : { message_id: 9 });
    const told = async () => {
      calls = [];
      for (rights of [true, false]) await recheckAccess(await liveBot(), GROUP);
      return calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text);
    };
    expect(await told()).toEqual([]);
    await (await settings()).saveGroupSettings(BOT, '', 'welcome', { review: true });
    expect(await told()).toEqual([expect.stringContaining('审批入群申请')]);
  });

  it('权限少了才告诉主人，查不到身份不算', async () => {
    const { recheckAccess } = await import('@/lib/groups/access');
    const { getCommunity } = await communities();
    await addCommunity();
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: true });
    await (await import('@/lib/bots/bot-settings')).updateBotSettings(BOT, (old) => ({ ...old, notifyTo: { type: 'private', id: '1', name: '老板' } }));
    let rights = true;
    answer = (method) => (method === 'getChat' ? { type: 'supergroup' } : method === 'getChatMember' ? { status: 'administrator', can_delete_messages: rights, can_restrict_members: true } : { message_id: 9 });
    await recheckAccess(await liveBot(), GROUP);
    expect((await getCommunity(BOT, GROUP))?.access).toMatchObject({ state: 'in', can: { delete: true, mute: true, approve: false } });
    expect(calls.filter((c) => c.method === 'sendMessage')).toEqual([]);
    rights = false;
    const bot = await liveBot();
    calls = [];
    await Promise.all(Array.from({ length: 10 }, () => recheckAccess(bot, GROUP, 'delete')));
    expect(calls.filter((c) => c.method === 'getChat')).toHaveLength(1);
    const told = calls.filter((c) => c.method === 'sendMessage');
    expect(told).toHaveLength(1);
    expect(told[0].body.text).toContain('删除别人的消息');
  });
});

describe('成员和处理记录', () => {
  it('一分钟内只加一次，退群重进不清零，三十天后从头算', async () => {
    const m = await members();
    const t = Date.now() - 60 * 24 * 60 * 60_000;
    expect(await m.addStrike(who, t)).toMatchObject({ counted: true });
    expect(await m.addStrike(who, t + 59_000)).toMatchObject({ counted: false });
    await m.addStrike(who, t + 61_000);
    await m.noteJoined(who, t + 70_000);
    expect((await sql('SELECT strikes FROM community_members'))[0].strikes).toBe(2);
    expect((await m.getGroupMember(who))?.strikes).toBe(0);
    expect(await m.addStrike(who)).toEqual({ counted: true, strikes: 1 });
  });

  it('同一条只能占一次；弄错了只扣一次，没加过次数的不扣', async () => {
    const a = await actions();
    const m = await members();
    const claim = (messageId: string) => a.claimAction({ ...who, messageId, rule: 'word', trial: false, excerpt: '加我微信' });
    const [first, again] = await Promise.all([claim('5'), claim('5')]);
    expect([first, again].filter(Boolean)).toHaveLength(1);
    const id = (first ?? again)!;
    await m.addStrike(who);
    await a.finishAction(id, { deleted: { ok: true }, muted: { ok: false, reason: 'is_admin' }, counted: true });
    const action = (await a.getAction(BOT, id))!;
    expect(action).toMatchObject({ excerpt: '加我微信', deleteResult: 'ok', muteResult: 'is_admin', counted: true });
    expect(String((await sql('SELECT excerpt FROM community_actions'))[0].excerpt)).not.toContain('加我微信');
    await a.undoAction(BOT, action, true);
    await a.undoAction(BOT, action, false);
    expect(await m.getGroupMember(who)).toMatchObject({ strikes: 0, trusted: true });
    expect(await a.getAction('q-bot', id)).toBeNull();
  });

  it('按成员删除：他说的话、记录都删，别人的留着，“不总结我”还记着', async () => {
    const m = await members();
    const { appendInboundChatUserMessage } = await import('@/lib/webhook/process-webhook-flows');
    await addCommunity();
    await run(said('我是小李'));
    const { getEventLogs } = await import('@/lib/kv/kv-logs');
    expect(JSON.stringify(await getEventLogs('telegram', BOT))).toContain('我是小李');
    await appendInboundChatUserMessage(said('我是小王', { sender: { userId: '8', nickname: '小王"uid":"7"', role: 'normal' } as MessageEvent['sender'] }));
    await (await actions()).claimAction({ ...who, messageId: '5', rule: 'word', trial: false, excerpt: 'x' });
    await m.setNoSummary(who, true);
    expect(await m.findMembers({ id: BOT, platform: 'telegram' }, GROUP, '小李')).toEqual([{ userId: '7', name: '小李' }]);
    await m.deleteMemberData({ id: BOT, platform: 'telegram' }, GROUP, '7');
    expect(await stored()).toEqual(['我是小王']);
    expect(JSON.stringify(await getEventLogs('telegram', BOT))).not.toContain('我是小李');
    expect(await sql('SELECT id FROM community_actions')).toEqual([]);
    expect([...(await m.listNoSummary(BOT, GROUP)).keys()]).toEqual(['7']);
    expect((await sql('SELECT name FROM community_members'))[0].name).toBeNull();
  });
});

describe('清理过期的', () => {
  const day = 24 * 60 * 60_000;
  const old = async (at: number) => db.execute("INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES (?, 'telegram', ?, ?, 'group', 'user', '旧消息', ?)", [`m${at}`, BOT, GROUP, new Date(at).toISOString()]);

  it('开着总结的群最多留 30 天，没开的不动', async () => {
    const { purgeGroups } = await import('@/lib/groups/purge');
    await addCommunity();
    await old(Date.now() - 31 * day);
    await purgeGroups();
    expect(await stored()).toHaveLength(1);
    await (await settings()).saveGroupSettings(BOT, '', 'summary', { enabled: true });
    await purgeGroups();
    expect(await stored()).toEqual([]);
  });

  it('离开半天后删掉群的数据；没用过群管理的，聊天记录留着', async () => {
    const { purgeGroups } = await import('@/lib/groups/purge');
    const leave = async () => {
      await addCommunity();
      await old(Date.now());
      await (await communities()).noteLeft(BOT, GROUP);
    };
    await leave();
    await purgeGroups(Date.now() + 11 * 60 * 60_000);
    expect(await sql('SELECT community_id FROM communities')).toHaveLength(1);
    await purgeGroups(Date.now() + 13 * 60 * 60_000);
    expect(await sql('SELECT community_id FROM communities')).toEqual([]);
    expect(await stored()).toHaveLength(1);
    await db.execute('DELETE FROM messages');
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: true });
    await leave();
    // 离开前关掉了也算用过
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: false });
    await purgeGroups(Date.now() + 13 * 60 * 60_000);
    expect(await stored()).toEqual([]);
  });

  it('没收到被移出的通知，隔一天自己查出来', async () => {
    const { purgeGroups } = await import('@/lib/groups/purge');
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: false });
    await addCommunity();
    answer = (method) => (method === 'getChatMember' ? { status: 'kicked' } : { type: 'supergroup' });
    await purgeGroups();
    expect(await (await communities()).listCommunities(BOT)).toEqual([]);
  });

  it('处理到一半停了的，记成中断，不补做', async () => {
    const { closeStuckActions } = await import('@/lib/groups/purge');
    const a = await actions();
    const id = (await a.claimAction({ ...who, messageId: '5', rule: 'word', trial: false, excerpt: '' }))!;
    await closeStuckActions();
    expect((await a.getAction(BOT, id))?.deleteResult).toBeNull();
    await closeStuckActions(Date.now() + 11 * 60_000);
    expect((await a.getAction(BOT, id))?.deleteResult).toBe('interrupted');
    expect(calls.filter((c) => c.method === 'deleteMessage')).toEqual([]);
  });
});

describe('发到群里之前', () => {
  const text = (t: string) => [{ type: 'text' as const, data: { text: t } }];
  const sent = () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text);

  it('去掉 @ 全体和违禁词；主人亲自发的、私聊的不动', async () => {
    const { withoutCheck } = await import('@/lib/groups/outgoing');
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: true, words: ['赌博'] });
    const bot = await liveBot();
    await bot.sendMessage({ type: 'group', groupId: GROUP }, text('@所有人 不要赌博'));
    await withoutCheck(() => bot.sendMessage({ type: 'group', groupId: GROUP }, text('@所有人 不要赌博')));
    await bot.sendMessage({ type: 'private', userId: '7' }, text('不要赌博'));
    const [checked, mine, direct] = sent() as string[];
    expect(checked).not.toMatch(/@所有人|赌博/);
    expect(mine).toContain('赌博');
    expect(direct).toContain('赌博');
  });
});

describe('绕着写的也拦得住', () => {
  it('网址、违禁词、@ 全体', async () => {
    const { checkOutgoing } = await import('@/lib/groups/outgoing');
    const { sendAs } = await import('@/lib/chat/ai-message');
    await (await settings()).saveGroupSettings(BOT, '', 'cleanup', { enabled: true, words: ['badword'], sites: ['ok.com'] });
    const check = (text: string) => sendAs(true, async () => String((await checkOutgoing({ id: BOT, platform: 'telegram' }, [{ type: 'text', data: { text } }], GROUP))[0].data.text));
    expect(await check('看 https://ok.com/?r=evil.com 和 evil.com 吧')).toBe('看 https://ok.com/?r=evil.com 和  吧');
    for (const x of ['evil．com', 'evil\u200b.com', 'e\u{E0100}vil.com']) expect(await check(`去 ${x} 看`)).toBe('去  看');
    for (const x of ['ba**dwo**rd', 'bad\u180Bword', 'ＢＡＤｗｏｒｄ']) expect(await check(`说 ${x} 了`)).toMatch(/^说 [＊*\u180B]+ 了$/);
    for (const [said, sent] of [
      ['官网是 https://ok.com，欢迎大家来看看', '官网是 https://ok.com，欢迎大家来看看'],
      ['官网：https://ok.com：欢迎', '官网：https://ok.com：欢迎'],
      ['[官网](https://ok.com)查看', '[官网](https://ok.com)查看'],
      ['官网https://ok.com欢迎大家', '官网https://ok.com欢迎大家'],
      ['请看 https://bad.com，以后再聊', '请看 ，以后再聊'],
      ['去 bad.com？好的，没问题', '去 ？好的，没问题'],
      ['去 https：//bad．com/a后面的话', '去 后面的话'],
      ['去 https://ok.com欢迎.evil.com 看', '去  看'],
      ['去 https://ok.com@evil.com 看', '去  看'],
      ['去 ev**il**.com 看', '去  看'],
      ['[https://ok.com](https://bad.com)', '[https://ok.com]()'],
      ['[https://ok.com/(](https://bad.com)', '[https://ok.com/(]()'],
      ['https://ok.com看https://bad.com', 'https://ok.com看'],
      ['https://ok.com)https://bad.com', 'https://ok.com)'],
      ['https://ok.com/a看https://bad.com', 'https://ok.com/a看'],
      ['官网 https://ok.com,欢迎', '官网 https://ok.com,欢迎'],
      ['https://ok.com～首页', 'https://ok.com～首页'],
      ['https://ok.com,x.bad.com', 'https://ok.com,'],
      ['https://ok.com,x@bad.com 看', ' 看'],
      ['https://ok.com)@bad.com 看', ' 看'],
      ['https://ok.com\\@bad.com 看', ' 看'],
      ['**App**https://ok.com', '**App**https://ok.com'],
    ]) expect(await check(said), said).toBe(sent);
    // 超长的只看前面一段，剩下的不再是能点的网址
    expect(await check(`https://ok.com,${'a'.repeat(3000)}@bad.com 看`)).not.toContain('://');
    const started = performance.now();
    await check('https://a.com中'.repeat(4000));
    await check('https://ok.com中'.repeat(4000));
    expect(performance.now() - started).toBeLessThan(5000);
    expect(await check('@@everyone <@a<@all>ll> 好')).not.toMatch(/@everyone|<@all>/);
    expect(await check('👨‍👩‍👧 一家人 ❤️')).toBe('👨‍👩‍👧 一家人 ❤️');
  });
});

describe('流水线', () => {
  const on = async (card: 'cleanup' | 'welcome' | 'summary') => (await settings()).saveGroupSettings(BOT, '', card, { enabled: true });
  const joined = () => ({ id: `j${++n}`, type: 'notice', subType: 'group_member_increase', happening: 'join', platform: 'telegram', botId: BOT, timestamp: Date.now(), groupId: GROUP, groupName: '客户群', sender: { userId: '7', nickname: '小李' }, raw: {} }) as unknown as BotEvent;

  it('都没打开时不调用卡片，消息照常存', async () => {
    await run(said('你好'));
    expect(state.guard).not.toHaveBeenCalled();
    expect(await stored()).toEqual(['你好']);
  });

  it('违规的不存；没违规的、检查出错的照常存', async () => {
    await on('cleanup');
    state.guard.mockResolvedValueOnce(true);
    await run(said('广告'));
    expect(await stored()).toEqual([]);
    await run(said('正常'));
    state.guard.mockRejectedValueOnce(new Error('坏了'));
    await run(said('检查坏了'));
    expect((await stored()).sort()).toEqual(['检查坏了', '正常'].sort());
  });

  it('改过的消息只查，不存也不回答；私聊不查', async () => {
    await on('cleanup');
    await run(said('改成广告', { edited: true }));
    expect(state.guard).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([]);
    await run(said('私聊', { subType: 'private', groupId: undefined }));
    expect(state.guard).toHaveBeenCalledTimes(1);
  });

  it('没有地方欢迎的进群也记下时间，机器人自己进群的不算', async () => {
    await on('cleanup');
    await on('welcome');
    const { getGroupMember } = await import('@/lib/groups/members');
    const who = { botId: BOT, communityId: GROUP, userId: '7' };
    await run({ ...joined(), ownStatus: 'added', happening: 'added' } as BotEvent);
    expect(await getGroupMember(who)).toBeNull();
    const event = { ...joined(), happening: undefined } as BotEvent;
    await run(event);
    expect((await getGroupMember(who))?.joinedAt).toBe(event.timestamp);
    expect(state.greet).not.toHaveBeenCalled();
  });

  it('关了自动回复：照样清理、审批，不再欢迎', async () => {
    await on('cleanup');
    await on('welcome');
    await (await import('@/lib/bots/bot-settings')).setBotPaused(BOT, true);
    await run(said('你好'));
    expect(state.guard).toHaveBeenCalledTimes(1);
    await run(joined());
    expect(state.greet).not.toHaveBeenCalled();
    expect(await sql('SELECT user_id FROM community_members')).toEqual([{ user_id: '7' }]);
    await run({ id: 'r1', type: 'request', subType: 'group_join', platform: 'telegram', botId: BOT, timestamp: Date.now(), groupId: GROUP, flag: 'f', sender: { userId: '7' }, raw: {} } as unknown as BotEvent);
    expect(state.join).toHaveBeenCalledTimes(1);
  });

  it('开着时欢迎新人', async () => {
    await on('welcome');
    await run(joined());
    expect(state.greet).toHaveBeenCalledTimes(1);
  });
});

describe('接口', () => {
  const call = async (path: 'uses' | 'groups' | 'groups/settings' | 'groups/access' | 'groups/notify' | 'groups/members' | 'groups/data', method: string, body?: unknown, botId = BOT, query = '') => {
    const routes = {
      uses: () => import('@/app/api/bots/[bot_id]/uses/route'),
      groups: () => import('@/app/api/bots/[bot_id]/groups/route'),
      'groups/settings': () => import('@/app/api/bots/[bot_id]/groups/settings/route'),
      'groups/access': () => import('@/app/api/bots/[bot_id]/groups/access/route'),
      'groups/notify': () => import('@/app/api/bots/[bot_id]/groups/notify/route'),
      'groups/members': () => import('@/app/api/bots/[bot_id]/groups/members/route'),
      'groups/data': () => import('@/app/api/bots/[bot_id]/groups/data/route'),
    };
    const route = (await routes[path]()) as Record<string, (r: NextRequest, p: { params: Promise<{ bot_id: string }> }) => Promise<Response>>;
    return route[method](new NextRequest(`http://localhost/x${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ bot_id: botId }) });
  };
  const ALL = [['uses', 'PUT'], ['groups', 'GET'], ['groups/settings', 'PUT'], ['groups/access', 'POST'], ['groups/notify', 'PUT'], ['groups/members', 'GET'], ['groups/data', 'DELETE']] as const;

  it('只有主人能用，一起接待的同事和外人都不行', async () => {
    for (const user of ['stranger', 'mate']) {
      state.user = user;
      for (const [path, method] of ALL) expect((await call(path, method, method === 'GET' ? undefined : {})).status, `${user} ${path}`).toBeGreaterThanOrEqual(403);
    }
  });

  it('打开清理违规：先要有通知的地方，自己搭的撤回流程要先停', async () => {
    await addCommunity();
    const open = { card: 'cleanup', patch: { enabled: true } };
    expect((await call('groups/settings', 'PUT', open)).status).toBe(409);
    expect((await call('groups/notify', 'PUT', { notifyTo: null, notifyUrl: '' })).status).toBe(400);
    expect((await call('groups/notify', 'PUT', { notifyTo: { type: 'private', id: '1', name: '老板' }, notifyUrl: '' })).status).toBe(200);
    const { insertCanvas, listBotCanvases, updateCanvas } = await import('@/lib/canvas/store');
    const { newStart } = await import('@/components/canvas/kinds');
    const graph = { nodes: [{ id: 'n1', x: 0, y: 0, data: newStart('message', ['广告']) }, { id: 'n2', x: 360, y: 0, data: { kind: 'recall' as const } }], links: [{ from: 'n1', out: 'out' as const, to: 'n2' }] };
    await insertCanvas({ id: 'c1', botId: BOT, ownerId: 'owner', name: '撤广告', enabled: true, event: 'message', graph, createdAt: Date.now(), updatedAt: Date.now() } as never);
    const refused = await call('groups/settings', 'PUT', open);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('撤广告');
    await updateCanvas((await listBotCanvases(BOT))[0], { enabled: false });
    const res = await call('groups/settings', 'PUT', open);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ shared: { cleanup: { enabled: true } }, communities: [{ id: GROUP, trialSince: expect.any(Number), liveAt: null }] });
    await Promise.all(state.work);
    expect(calls.some((c) => c.method === 'getWebhookInfo' || c.method === 'setWebhook')).toBe(true);
  });

  it('认不出的项、不在的群、平台没有的卡片都不收', async () => {
    await addCommunity();
    const bad: [unknown, number, string?][] = [
      [{ card: 'cleanup', patch: { nope: 1 } }, 400],
      [{ card: 'cleanup', patch: { words: [''] } }, 400],
      [{ card: 'cleanup', patch: null }, 400],
      [{ card: 'other', patch: {} }, 400],
      [{ card: 'cleanup', communityId: '-999', patch: { flood: false } }, 404],
      [{ card: 'summary', patch: { keepDays: 31 } }, 400],
      [{ card: 'summary', patch: { keepDays: 7 } }, 400, 'q-bot'],
    ];
    for (const [body, status, botId] of bad) expect((await call('groups/settings', 'PUT', body, botId)).status, JSON.stringify(body)).toBe(status);
    expect(await sql('SELECT * FROM community_settings')).toEqual([]);
  });

  it('改通知和拿来做什么，不动别的设置', async () => {
    const { updateBotSettings, getBotSettings } = await import('@/lib/bots/bot-settings');
    await updateBotSettings(BOT, (old) => ({ ...old, welcome: '你好', keepDays: 30 }));
    await call('uses', 'PUT', { uses: ['groups', 'answer'] });
    await call('groups/notify', 'PUT', { notifyTo: { type: 'group', id: '-5', name: '管理群' }, notifyUrl: '' });
    expect(await getBotSettings(BOT)).toMatchObject({ welcome: '你好', keepDays: 30, uses: ['answer', 'groups'], notifyTo: { id: '-5' } });
    expect((await call('uses', 'PUT', { uses: ['x'] })).status).toBe(400);
  });

  it('删整个群的记录：设置和信任的人留着；别的机器人的群删不到', async () => {
    const m = await members();
    await addCommunity();
    await run(said('一句话'));
    await m.addStrike(who);
    await m.setTrusted({ ...who, userId: '8', name: '小王' }, true);
    await (await settings()).saveGroupSettings(BOT, GROUP, 'cleanup', { flood: false });
    expect((await call('groups/data', 'DELETE', { communityId: GROUP }, 'q-bot')).status).toBe(404);
    expect((await call('groups/data', 'DELETE', { communityId: GROUP })).status).toBe(200);
    expect(await stored()).toEqual([]);
    expect(await sql('SELECT user_id, name FROM community_members')).toEqual([{ user_id: '8', name: '小王' }]);
    expect((await (await settings()).getGroupSettings(BOT, GROUP)).cleanup.flood).toBe(false);
  });
});
