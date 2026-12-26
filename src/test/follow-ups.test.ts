import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { findProblems, onlyPlans, passesOn, takesAll, type CanvasLink, type Graph, type NodeData, type StartData } from '@/lib/canvas/graph';
import { dueAfter } from '@/lib/follow-ups/due';
import { isScheduledTaskDue, nextRunAt, validateCronExpression } from '@/lib/runtime/cron-due';
import { fromCron, isPast, toCron, zonedTime } from '@/lib/shared/schedule-time';
import { SYSTEM_ROLES } from '@/types/auth';

/** 过一段时间再联系：流程里等着继续的，和主人自己约的 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-follow-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] }, sent: [] as { to: string; text: string }[], refuse: false }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

let data: typeof import('@/lib/persistence/data');
let db: (typeof import('@/lib/data-layer'))['db'];
const NOBODY = { type: 'private' as const, id: '', name: '' };
const start = (d: Partial<StartData> = {}): NodeData => ({
  kind: 'start', event: 'message', words: [], where: 'private', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 }, timezone: 'Asia/Shanghai', to: NOBODY, ...d,
});
const say1 = (text: string): NodeData => ({ kind: 'reply', texts: [text] });
const later = (keeps = false): NodeData => ({ kind: 'later', amount: 5, unit: 'minute', keeps });
/** links：默认一步接一步；分了岔的写成 “从 出口 到” */
const graph = (nodes: NodeData[], links?: string[]): Graph => ({
  nodes: nodes.map((d, i) => ({ id: `n${i}`, x: 0, y: 0, data: d })),
  links: links
    ? links.map((l) => { const [from, out, to] = l.split(' '); return { from: `n${from}`, out: out as CanvasLink['out'], to: `n${to}` }; })
    : nodes.slice(1).map((_, i) => ({ from: `n${i}`, out: 'out' as const, to: `n${i + 1}` })),
});

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${id}', '${id}@test.local', '${id}', 1, '2026-01-01', '2026-01-01')`);
  await data.saveBot({ id: 'b1', platform: 'telegram', name: '小店', enabled: true, config: { accessToken: 't' }, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
  await data.saveBot({ id: 'w1', platform: 'wechat_mp', name: '公众号', enabled: true, config: {}, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(async (target, message) => {
    if (state.refuse) return { success: false, error: 'blocked' };
    const { userId, groupId } = target as { userId?: string; groupId?: string };
    state.sent.push({ to: String(userId ?? groupId), text: message.map((s) => (s.data as { text?: string }).text ?? '').join('') });
    return { success: true, messageId: String(state.sent.length) };
  });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  state.user = { id: 'alice', permissions: [...SYSTEM_ROLES.MEMBER.permissions, 'agents:manage'] };
  state.sent.length = 0;
  state.refuse = false;
  for (const table of ['bot_canvases', 'waiting_chats', 'paused_chats', 'follow_ups', 'broadcast_opt_outs']) await db.execute(`DELETE FROM ${table}`).catch(() => undefined);
  const { DEFAULT_BOT_SETTINGS, saveBotSettings } = await import('@/lib/bots/bot-settings');
  await saveBotSettings('b1', { ...DEFAULT_BOT_SETTINGS, notifyTo: { type: 'private', id: '99', name: '我' } });
});

const flow = async (g: Graph) => {
  const { POST } = await import('@/app/api/bots/[bot_id]/canvases/route');
  const res = await POST(new NextRequest('http://x/api', { method: 'POST', body: JSON.stringify({ name: '流程', enabled: true, graph: g }) }), { params: Promise.resolve({ bot_id: 'b1' }) });
  expect(await res.json()).not.toHaveProperty('error');
};
let update = 0;
const say = async (from: number, text: string) => {
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const adapter = new TelegramAdapter();
  const bot = adapter.getOrCreateBot((await data.getBot('b1'))!);
  const id = ++update;
  const event = await adapter.parseEvent('b1', { update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), text, chat: { id: from, type: 'private' }, from: { id: from, first_name: '小李', is_bot: false } } }, {});
  const before = state.sent.length;
  await runWebhookFlowPipeline({ platform: 'telegram', botId: 'b1', event: event!, bot, traceId: 't' });
  return state.sent.slice(before).map((x) => x.text);
};
const planned = async () => Number((await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM follow_ups WHERE fired = 0'))!.n);
/** 假装时间到了，返回发出去的 */
const pass = async (ms = 60_000) => {
  await db.execute('UPDATE follow_ups SET due_at = ?', [Date.now() - ms]);
  const before = state.sent.length;
  await (await import('@/lib/follow-ups/run')).runDueFollowUps();
  return state.sent.slice(before);
};
const plan = async (body: object, method: 'POST' | 'DELETE' = 'POST') => {
  const route = await import('@/app/api/chat/customer/follow-ups/route');
  const res = await route[method](new NextRequest('http://x/api', { method, body: JSON.stringify({ bot_id: 'b1', peer_id: '1', ...body }) }));
  return { status: res.status, body: await res.json() };
};
const soon = () => Date.now() + 3_600_000;

it('没下文就再问一句，只问一次；中间说过话就不问', async () => {
  await flow(graph([start({ words: ['价格'] }), say1('99 元'), later(), say1('{name}，还需要吗？你问的是「{message}」')]));
  expect(await say(1, '价格')).toEqual(['99 元']);
  expect(await planned()).toBe(1);
  expect(await pass()).toEqual([{ to: '1', text: '小李，还需要吗？你问的是「价格」' }]);
  expect(await pass()).toEqual([]);
  // 又问一次：重新算时间，不会有两份
  await say(1, '价格');
  await say(1, '价格');
  expect(await planned()).toBe(1);
  await say(1, '好的谢谢');
  expect(await planned()).toBe(0);
  // 发过的话能在会话里看到
  expect(await db.queryOne("SELECT id FROM messages WHERE peer_id = '1' AND content LIKE '%还需要吗%'")).not.toBeNull();
});

it('选了“照样继续”的，中间说过话也发；走到贴了标签的那边就不发', async () => {
  await flow(graph([start({ words: ['下单'] }), say1('付完截个图'), later(true), { kind: 'check', by: 'tag', tag: '已付', words: [] }, say1('定金还没收到')], ['0 out 1', '1 out 2', '2 out 3', '3 no 4']));
  await say(1, '下单');
  await say(2, '下单');
  await say(1, '好的');
  const { addTag } = await import('@/lib/customers/profile');
  await addTag('b1', '2', '已付');
  expect(await pass()).toEqual([{ to: '1', text: '定金还没收到' }]);
});

it('什么都没回就要过一段时间：当时照常回答，关键词流程和问资料也不挡它', async () => {
  const quiet = graph([start(), later(), say1('还在吗')]);
  expect([onlyPlans(quiet), passesOn(quiet), takesAll(quiet)]).toEqual([true, true, false]);
  await flow(quiet);
  await flow(graph([start({ words: ['地址'] }), say1('人民路')]));
  await flow(graph([start({ words: ['预约'] }), { kind: 'ask', items: [{ key: 'custom', label: '人数', question: '几位？' }, { key: 'custom', label: '忌口', question: '有忌口吗？' }] }, say1('记下了')]));
  expect(await say(1, '地址')).toEqual(['人民路']);
  expect(await planned()).toBe(1);
  expect(await say(1, '预约')).toEqual(['几位？']);
  expect(await say(1, '3')).toEqual(['有忌口吗？']);
  expect(await planned()).toBe(1);
  expect(await pass()).toEqual([{ to: '1', text: '还在吗' }]);
});

it('“没下文再问”不打扰刚填齐资料的，和还在等主人回的', async () => {
  await flow(graph([start(), later(), say1('还需要帮忙吗')]));
  await flow(graph([start({ words: ['预约'] }), { kind: 'ask', items: [{ key: 'custom', label: '人数', question: '几位？' }] }, say1('记下了')]));
  await flow(graph([start({ words: ['投诉'] }), say1('这就叫人'), { kind: 'human', to: { type: 'private', id: '', name: '' } }]));
  await say(1, '预约');
  expect(await say(1, '3')).toContain('记下了');
  await say(1, '好的谢谢');
  await say(2, '多少钱');
  const { markWaiting } = await import('@/lib/chat/waiting');
  await say(3, '多少钱');
  await markWaiting('b1', { peerType: 'contact', peerId: '3' }, 'human');
  expect(await planned()).toBe(3);
  expect(await pass()).toEqual([{ to: '2', text: '还需要帮忙吗' }]);
});

it('问完资料以后过一天再问的，照样发', async () => {
  await flow(graph([start({ words: ['预约'] }), { kind: 'ask', items: [{ key: 'custom', label: '人数', question: '几位？' }] }, later(), say1('满意吗')]));
  await say(1, '预约');
  await say(1, '3');
  expect(await planned()).toBe(1);
  expect(await pass()).toEqual([{ to: '1', text: '满意吗' }]);
});

it('分两路后汇到同一步，没回过话的那边照常回答', async () => {
  await flow(graph([start(), { kind: 'check', words: ['价格'] }, say1('99'), later(), say1('还要吗')], ['0 out 1', '1 yes 2', '2 out 3', '1 no 3', '3 out 4']));
  await flow(graph([start({ where: 'all' }), say1('平时的回答')]));
  expect(await say(1, '价格')).toEqual(['99']);
  expect(await say(1, '在吗')).toEqual(['平时的回答']);
  expect(await planned()).toBe(1);
});

it('要问的都已经知道、一句没问时，也照常回答；肯定回过话的才算占下这条消息', async () => {
  const { takesAll } = await import('@/lib/canvas/graph');
  const { setField } = await import('@/lib/customers/profile');
  const ask = graph([start(), { kind: 'ask', items: [{ key: 'phone', label: '电话', question: '电话？' }] }, later(), say1('还要吗')]);
  expect(takesAll(ask)).toBe(false);
  expect(takesAll(graph([start({ where: 'all' }), say1('好'), later(), say1('还要吗')]))).toBe(true);
  await setField('b1', '1', { key: 'phone', label: '电话', value: '13800138000', source: 'owner' });
  await flow(ask);
  await flow(graph([start({ where: 'all' }), say1('平时的回答')]));
  expect(await say(1, '在吗')).toEqual(['平时的回答']);
  expect(await planned()).toBe(1);
});

it('两句话同时走到同一步，只约一次', async () => {
  await flow(graph([start(), say1('好'), later(), say1('还在吗')]));
  await Promise.all([say(1, 'a'), say(1, 'b'), say(1, 'c')]);
  expect(await planned()).toBe(1);
});

it('停用的机器人和约得多的主人不耽误别人；重新启用后接着发', async () => {
  const bot = { platform: 'telegram' as const, config: { accessToken: 'x' }, createdAt: 1, updatedAt: 1 };
  await data.saveBot({ ...bot, id: 'off', name: '停用的', enabled: false, ownerId: 'bob' });
  const { planByOwner } = await import('@/lib/follow-ups/store');
  const dueAt = Date.now() - 1000;
  const one = (botId: string, peerId: string) => planByOwner({ botId, peerId, action: 'send', text: `${botId} ${peerId}`, dueAt, keeps: true });
  for (let i = 0; i < 15; i++) await one('off', String(i));
  await one('b1', '7');
  expect(await pass()).toEqual([{ to: '7', text: 'b1 7' }]);
  expect(await planned()).toBe(15);
  await data.updateBot({ ...bot, id: 'off', name: '停用的', enabled: true, ownerId: 'bob' });
  expect(await pass()).toHaveLength(10);
  expect(await pass()).toHaveLength(5);
  // 停了很久才启用的，不再直接发，交给主人
  await planByOwner({ botId: 'off', peerId: 'old', action: 'send', text: '周六活动', dueAt: Date.now() - 2 * 86_400_000, keeps: true });
  const before = state.sent.length;
  await (await import('@/lib/follow-ups/run')).runDueFollowUps();
  expect(state.sent.slice(before)).toEqual([]);
  const { listWaiting } = await import('@/lib/chat/waiting');
  expect([...(await listWaiting('off')).values()].map((w) => w.reason)).toEqual(['unsent']);
  // 没有聊天记录的人也列出来
  const { listThreads } = await import('@/lib/chat/threads');
  expect((await listThreads({ id: 'off', platform: 'telegram' })).map((x) => x.id)).toContain('old');
});

it('前面记下的内容过后还能用；后面能接着问、叫人来', async () => {
  await flow(graph([start({ words: ['订单'] }), { kind: 'pick', what: 'number', pattern: '', name: '单号' }, say1('好'), later(), say1('{单号} 收到了吗'), { kind: 'human', to: NOBODY }]));
  await say(1, '订单 1024');
  const sent = await pass();
  expect(sent[0]).toEqual({ to: '1', text: '1024 收到了吗' });
  expect(sent[1].to).toBe('99');
  expect(sent[1].text).toContain('要找你');
});

it('主人接手、停用流程、暂停、退订或者晚了一天，都不发', async () => {
  const { pauseChat, resumeChat, DEFAULT_BOT_SETTINGS, saveBotSettings } = await import('@/lib/bots/bot-settings');
  const { optOut, optIn } = await import('@/lib/broadcast/store');
  const peer = { peerType: 'contact' as const, peerId: '1' };
  await flow(graph([start({ words: ['价格'] }), say1('99'), later(), say1('还要吗')]));
  const again = async () => { await resumeChat('b1', peer); await say(1, '价格'); expect(await planned()).toBe(1); };
  await again();
  await pauseChat('b1', peer, Date.now() + 1e6);
  expect(await pass()).toEqual([]);
  await again();
  await optOut('b1', '1');
  expect(await pass()).toEqual([]);
  await optIn('b1', '1');
  await again();
  expect(await pass(25 * 3_600_000)).toEqual([]);
  await again();
  await saveBotSettings('b1', { ...DEFAULT_BOT_SETTINGS, paused: true });
  expect(await pass()).toEqual([]);
  await saveBotSettings('b1', DEFAULT_BOT_SETTINGS);
  await again();
  await db.execute('UPDATE bot_canvases SET enabled = 0');
  expect(await pass()).toEqual([]);
  expect(await planned()).toBe(0);
});

it('主人约好发给他：对方先说话就不发；没发出去要告诉主人', async () => {
  expect((await plan({ action: 'send', text: '到货了', due_at: soon() })).body.followUps).toMatchObject([{ action: 'send', text: '到货了', fired: false }]);
  await say(1, '在吗');
  expect(await planned()).toBe(0);
  await plan({ action: 'send', text: '到货了', due_at: soon(), keeps: true });
  await say(1, '在吗');
  expect(await pass()).toEqual([{ to: '1', text: '到货了' }]);
  await plan({ action: 'send', text: '又到货了', due_at: soon() });
  state.refuse = true;
  await pass();
  expect(await db.queryOne("SELECT reason FROM waiting_chats WHERE peer_id = '1'")).toMatchObject({ reason: 'unsent' });
});

it('提醒我：到时间进“等你回复”并通知主人，处理完才消失；很久没聊的也列出来', async () => {
  await say(1, '考虑一下');
  await db.execute("UPDATE messages SET created_at = '2026-01-01T00:00:00.000Z' WHERE peer_id = '1'");
  await plan({ action: 'remind', text: '问问考虑得怎么样', due_at: soon() });
  const [notice] = await pass();
  expect(notice.to).toBe('99');
  expect(notice.text).toContain('该跟进了\n问问考虑得怎么样');
  const { listThreads } = await import('@/lib/chat/threads');
  expect((await listThreads({ id: 'b1', platform: 'telegram' })).find((x) => x.id === '1')?.waiting).toBe('due');
  const { listFollowUps } = await import('@/lib/follow-ups/store');
  expect(await listFollowUps('b1', '1')).toMatchObject([{ fired: true }]);
  const { markHandled, restoreWaiting } = await import('@/lib/chat/waiting');
  const peer = { peerType: 'contact' as const, peerId: '1' };
  await markHandled('b1', peer);
  expect(await listFollowUps('b1', '1')).toEqual([]);
  await restoreWaiting('b1', peer, 'due');
  expect(await listFollowUps('b1', '1')).toHaveLength(1);
});

it('别人的机器人约不了；过去的时间、发不了的平台、太多个都不收', async () => {
  const { body } = await plan({ action: 'remind', text: 'x', due_at: soon() });
  state.user = { ...state.user, id: 'bob' };
  expect((await plan({ action: 'remind', text: 'x', due_at: soon() })).status).toBeGreaterThanOrEqual(400);
  expect((await plan({ id: body.followUps[0].id }, 'DELETE')).status).toBeGreaterThanOrEqual(400);
  state.user = { ...state.user, id: 'alice' };
  expect(await planned()).toBe(1);
  expect((await plan({ action: 'remind', text: 'x', due_at: Date.now() - 1 })).status).toBe(400);
  expect((await plan({ bot_id: 'w1', action: 'send', text: 'x', due_at: soon() })).status).toBe(400);
  expect((await plan({ bot_id: 'w1', action: 'remind', text: 'x', due_at: soon() })).status).toBe(200);
  for (let i = 0; i < 19; i++) await plan({ action: 'remind', text: 'x', due_at: soon() });
  expect((await plan({ action: 'remind', text: 'x', due_at: soon() })).status).toBe(403);
  expect((await plan({ id: body.followUps[0].id }, 'DELETE')).body.followUps).toHaveLength(19);
});

it('半夜到时间的挪到早上 9 点；按分钟算的不挪', () => {
  const at = (iso: string) => Date.parse(iso);
  const from = (amount: number, unit: 'minute' | 'hour' | 'day', now: string) => new Date(dueAfter(amount, unit, 'Asia/Shanghai', at(now))).toISOString();
  expect(from(3, 'hour', '2026-12-26T04:00:00Z')).toBe('2026-12-26T07:00:00.000Z');
  expect(from(3, 'hour', '2026-12-26T12:30:00Z')).toBe('2026-12-27T01:00:00.000Z');
  expect(from(1, 'day', '2026-12-25T19:20:00Z')).toBe('2026-12-27T01:00:00.000Z');
  expect(from(5, 'minute', '2026-12-25T19:20:00Z')).toBe('2026-12-25T19:25:00.000Z');
});

it('只发一次的定时：按时区算，发过就不再发', () => {
  const at = { repeat: 'once' as const, time: '09:30', weekday: 1, day: 1, date: '2026-12-30' };
  const cron = toCron(at);
  expect(fromCron(cron)).toEqual(at);
  const due = Date.parse('2026-12-30T01:30:00Z');
  expect(nextRunAt(cron, 'Asia/Shanghai', due - 1)).toBe(due);
  expect(nextRunAt(cron, 'Asia/Shanghai', due)).toBeNull();
  expect(zonedTime('2026-07-01', '09:30', 'America/New_York')).toBe(Date.parse('2026-07-01T13:30:00Z'));
  expect(zonedTime('2026-03-08', '12:00', 'America/New_York')).toBe(Date.parse('2026-03-08T16:00:00Z'));
  expect(validateCronExpression('once 2026-02-30 09:30', 'UTC').ok).toBe(false);
  expect(validateCronExpression(cron, 'UTC').ok).toBe(true);
  const past = 'once 2020-01-01 09:00';
  expect(isScheduledTaskDue(past, 'UTC', null, Date.parse('2019-12-31'))).toBe(true);
  expect(isScheduledTaskDue(past, 'UTC', Date.parse('2020-01-01T09:00:30Z'), Date.parse('2019-12-31'))).toBe(false);
  expect(isPast({ ...at, date: undefined }, 'UTC')).toBe(true);
  const g = graph([start({ event: 'time', where: 'all', to: { type: 'private', id: '1', name: '' }, at: { ...at, date: '2020-01-01' } }), say1('x')]);
  expect(findProblems(g, 'telegram')).toEqual([{ id: 'n0', code: 'past' }]);
});

it('没有下一步、可能在群里、平台不能主动发时不能开启', () => {
  expect(findProblems(graph([start(), say1('x'), later()]), 'telegram')).toEqual([{ id: 'n2', code: 'step' }]);
  expect(findProblems(graph([start({ where: 'all' }), later(), say1('x')]), 'telegram')).toEqual([{ id: 'n1', code: 'private' }]);
  expect(findProblems(graph([start({ where: 'all' }), later(), say1('x')]), 'wechat_mp')).toEqual([{ id: 'n1', code: 'unsupported' }]);
});
