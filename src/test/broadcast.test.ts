import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { optOutWord } from '@/lib/broadcast/rules';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 群发：只发给确认过的人，不重复发，能停能接着发，对方能退订 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-broadcast-'));
const session = vi.hoisted(() => ({ id: 'alice' }));
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/broadcast/rules', async (original) => ({ ...(await original<typeof import('@/lib/broadcast/rules')>()), gapOf: () => 0 }));

type Sent = { to: string; text: string };
let sent: Sent[] = [];
/** 平台对发给某个聊天的消息怎么回答 */
let respond: (to: string) => object;
const ok = { ok: true, result: { message_id: 1 } };
const refused = (description: string) => ({ ok: false, description });

let db: typeof import('@/lib/data-layer').db;
let list: typeof import('@/app/api/bots/[bot_id]/broadcasts/route').GET;
let create: typeof import('@/app/api/bots/[bot_id]/broadcasts/route').POST;
let change: typeof import('@/app/api/bots/[bot_id]/broadcasts/[id]/route').PATCH;
let detail: typeof import('@/app/api/bots/[bot_id]/broadcasts/[id]/route').GET;
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let runBroadcast: typeof import('@/lib/broadcast/send').runBroadcast;
let resumeBroadcasts: typeof import('@/lib/broadcast/send').resumeBroadcasts;
let listThreads: typeof import('@/lib/chat/threads').listThreads;
let store: ReturnType<typeof import('@/lib/persistence').getChatStore>;

const config = (id: string, platform: string) =>
  ({ id, platform, name: id, enabled: true, ownerId: 'alice', config: { accessToken: '9:t', secret: 's', botToken: 'x' }, createdAt: 1, updatedAt: 1 }) as BotConfig;
const params = (bot_id = 'tg') => ({ params: Promise.resolve({ bot_id }) });
const json = (method: string, body: object) => new NextRequest('http://t/api', { method, body: JSON.stringify(body) });
const state = async (botId = 'tg') => (await (await list(new NextRequest('http://t/api?audience=1'), params(botId))).json()) as any;

let n = 0;
const post = (to: string[], { id = `broadcast-${++n}`, text = '周六八折', botId = 'tg', sendAt = undefined as number | undefined } = {}) =>
  create(json('POST', { id, text, send_at: sendAt, to: to.map((x) => ({ type: x.split(':')[0], id: x.split(':')[1] })) }), params(botId));
const act = (id: string, action: string, bot_id = 'tg') => change(json('PATCH', { action }), { params: Promise.resolve({ bot_id, id }) });
const flush = async () => {
  for (const run of later.splice(0)) await run();
};
const say = async (chat: number, text: string) => {
  n++;
  const res = await webhook(
    new NextRequest('http://x/api', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({ update_id: 5000 + n, message: { message_id: 5000 + n, date: 1, chat: { id: chat, type: 'private' }, from: { id: chat, first_name: 'C' }, text } }),
    }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'tg' }) },
  );
  expect(res.status).toBe(200);
};
const chatted = async (botId: string, platform: string, ids: string[]) => {
  for (const [i, id] of ids.entries()) {
    await store.upsertContact({ platform, botId, contact: { id, name: `客人${id}` } });
    await store.appendMessage({ platform, botId, peerType: 'contact', peerId: id, cap: 100, message: { id: `m${i}`, role: 'user', text: '在吗', timestamp: 1 } });
  }
};

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  const data = await import('@/lib/persistence/data');
  for (const bot of [config('tg', 'telegram'), config('dc', 'discord'), config('mp', 'wechat_mp')]) await data.saveBot(bot);
  ({ GET: list, POST: create } = await import('@/app/api/bots/[bot_id]/broadcasts/route'));
  ({ PATCH: change, GET: detail } = await import('@/app/api/bots/[bot_id]/broadcasts/[id]/route'));
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  ({ runBroadcast, resumeBroadcasts } = await import('@/lib/broadcast/send'));
  ({ listThreads } = await import('@/lib/chat/threads'));
  store = (await import('@/lib/persistence')).getChatStore();
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    const to = String(body.chat_id);
    const answer = respond(to);
    if ((answer as typeof ok).ok) sent.push({ to, text: body.text });
    return Response.json(answer);
  });
  await chatted('dc', 'discord', ['77']);
  await store.upsertGroup({ platform: 'discord', botId: 'dc', group: { id: 'c1', name: '公告' } });
});

beforeEach(async () => {
  session.id = 'alice';
  sent = [];
  later.length = 0;
  respond = () => ok;
  for (const table of ['broadcasts', 'broadcast_optouts', 'messages', 'contacts']) await db.execute(`DELETE FROM ${table} WHERE bot_id = 'tg'`);
  await db.execute("DELETE FROM `groups` WHERE bot_id = 'tg'");
  await chatted('tg', 'telegram', ['1', '2', '3']);
  await store.upsertGroup({ platform: 'telegram', botId: 'tg', group: { id: '-9', name: '老客群' } });
  // 只在群里说过话的人没有和机器人私聊过
  await store.upsertContact({ platform: 'telegram', botId: 'tg', contact: { id: '50', name: '群友' } });
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('发给选中的人和群，个人的带退订说明', async () => {
  const { peers } = await state();
  expect(peers.map((x: any) => x.id).sort()).toEqual(['-9', '1', '2', '3']);
  expect((await post(['contact:1', 'contact:2', 'group:-9', 'contact:50', 'contact:999'])).status).toBe(200);
  await flush();
  expect(sent.map((x) => x.to).sort()).toEqual(['-9', '1', '2']);
  expect(sent.find((x) => x.to === '1')!.text).toContain('退订');
  expect(sent.find((x) => x.to === '-9')!.text).toBe('周六八折');
  const [done] = (await state()).broadcasts;
  expect(done).toMatchObject({ status: 'done', total: 3, counts: { sent: 3, todo: 0 } });
});

it('同一次提交两遍、几个进程同时发，每人只收到一次', async () => {
  const id = 'same-broadcast';
  const replies = await Promise.all([post(['contact:1', 'contact:2'], { id }), post(['contact:1', 'contact:2'], { id })]);
  expect(replies.map((x) => x.status)).toEqual([200, 200]);
  await Promise.all([flush(), runBroadcast(id), runBroadcast(id), resumeBroadcasts()]);
  await resumeBroadcasts();
  expect(sent.map((x) => x.to).sort()).toEqual(['1', '2']);
});

it('一次只能有一个在发，24 小时内有次数上限', async () => {
  await post(['contact:1']);
  expect((await post(['contact:2'])).status).toBe(409);
  await flush();
  for (let i = 0; i < 9; i++) {
    expect((await post(['contact:1'])).status).toBe(200);
    await flush();
  }
  expect((await post(['contact:1'])).status).toBe(429);
});

it('停止后不再发，接着发时只发剩下的', async () => {
  const id = 'stop-broadcast';
  await post(['contact:1', 'contact:2', 'contact:3'], { id });
  // 发送途中点停止
  const targets = await db.query<{ peer_id: string }>('SELECT peer_id FROM broadcast_targets WHERE broadcast_id = ? ORDER BY position', [id]);
  const second = targets[1].peer_id;
  respond = (to) => {
    if (to === second) void db.execute("UPDATE broadcasts SET status = 'stopped', reason = 'user' WHERE id = ?", [id]);
    return ok;
  };
  await flush();
  expect(sent).toHaveLength(2);
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'stopped', reason: 'user', counts: { sent: 2, todo: 1 } });
  respond = () => ok;
  expect((await act(id, 'resume')).status).toBe(200);
  await flush();
  expect(sent.map((x) => x.to).sort()).toEqual(['1', '2', '3']);
  expect((await state()).broadcasts[0].status).toBe('done');
});

it('进程中断后接着发，发到一半的那个不重发', async () => {
  const id = 'crash-broadcast';
  await post(['contact:1', 'contact:2', 'contact:3'], { id });
  later.length = 0;
  await db.execute("UPDATE broadcast_targets SET state = 'sending' WHERE broadcast_id = ? AND position = 0", [id]);
  await resumeBroadcasts();
  expect(sent).toHaveLength(2);
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'done', counts: { sent: 2, unknown: 1 } });
});

it('名单没写完就中断的，一个都不发', async () => {
  const id = 'half-broadcast';
  await post(['contact:1', 'contact:2'], { id });
  later.length = 0;
  await db.execute('DELETE FROM broadcast_targets WHERE broadcast_id = ? AND position = 1', [id]);
  await resumeBroadcasts();
  expect(sent).toEqual([]);
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'stopped', reason: 'incomplete' });
  expect((await act(id, 'resume')).status).toBe(409);
});

it('拉黑的人不影响其他人；平台说太快时过一会儿再发给同一个人', async () => {
  respond = (to) => (to === '2' ? refused('Forbidden: bot was blocked by the user') : ok);
  await post(['contact:1', 'contact:2', 'contact:3']);
  await flush();
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'done', counts: { sent: 2, blocked: 1 } });

  sent = [];
  respond = () => refused('Too Many Requests: retry after 40');
  await post(['contact:1']);
  await flush();
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'sending', counts: { todo: 1 } });
  respond = () => ok;
  await resumeBroadcasts();
  expect(sent).toEqual([]);
  await db.execute("UPDATE broadcasts SET lease_until = 1 WHERE status = 'sending'");
  await resumeBroadcasts();
  expect(sent).toHaveLength(1);
});

it('平台这个月的条数用完时马上停下，说明原因，之后还能接着发', async () => {
  await chatted('tg', 'telegram', ['1', '2']);
  respond = () => refused('LINE API error: 429 {"message":"You have reached your monthly limit."}');
  await post(['contact:1', 'contact:2']);
  await flush();
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'stopped', reason: 'quota' });
  respond = () => ok;
  await act(`broadcast-${n}`, 'resume');
  await flush();
  expect(sent.map((x) => x.to).sort()).toEqual(['1', '2']);
});

it('没等到平台回应的不重发，也能看到谁没收到', async () => {
  const id = 'timeout-broadcast';
  respond = (to) => {
    if (to === '2') throw new Error('The operation was aborted due to timeout');
    return ok;
  };
  await post(['contact:1', 'contact:2'], { id });
  await flush();
  await resumeBroadcasts();
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'done', counts: { sent: 1, unknown: 1 } });
  const { targets } = await (await detail(new NextRequest('http://t/api'), { params: Promise.resolve({ bot_id: 'tg', id }) })).json();
  expect(targets.map((x: any) => [x.name, x.state])).toEqual([['客人2', 'unknown'], ['客人1', 'sent']]);
  const other = await (await detail(new NextRequest('http://t/api'), { params: Promise.resolve({ bot_id: 'dc', id }) })).json();
  expect(other.targets).toEqual([]);
  // 可能收到了，所以他能退订
  sent = [];
  respond = () => ok;
  await say(2, '退订');
  expect(sent).toHaveLength(1);
});

it('连着出错就停下，停用的机器人不发', async () => {
  await chatted('tg', 'telegram', ['4', '5', '6', '7']);
  respond = () => refused('Unauthorized');
  await post(['1', '2', '3', '4', '5', '6', '7'].map((x) => `contact:${x}`));
  await flush();
  expect((await state()).broadcasts[0]).toMatchObject({ status: 'stopped', reason: 'errors', counts: { failed: 5, todo: 2 } });

  respond = () => ok;
  await post(['contact:1']);
  await db.execute("UPDATE bots SET enabled = 0 WHERE id = 'tg'");
  await flush();
  expect(sent).toEqual([]);
  expect((await state()).broadcasts[0].reason).toBe('botOff');
  expect((await post(['contact:1'])).status).toBe(400);
  await db.execute("UPDATE bots SET enabled = 1 WHERE id = 'tg'");
});

it('收到过群发的人能退订和重新订阅；没收到过的人也算退订，但那句话照常交给机器人', async () => {
  await say(3, '退订');
  expect(sent).toEqual([]);
  expect((await state()).optedOut).toBe(1);
  await say(3, '退订');
  await say(3, '订阅');
  expect(sent).toEqual([]);
  expect((await state()).optedOut).toBe(0);
  await post(['contact:1']);
  await flush();
  sent = [];
  await say(1, ' STOP. ');
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toContain('SUBSCRIBE');
  let now = await state();
  expect(now.optedOut).toBe(1);
  expect(now.peers.map((x: any) => x.id)).not.toContain('1');
  expect((await post(['contact:1'])).status).toBe(400);
  await say(1, '订阅');
  now = await state();
  expect(now.peers.map((x: any) => x.id)).toContain('1');
});

it('约好时间的到点才发，能取消；过去和太远的时间不收；晚太久不自动发', async () => {
  const soon = Date.now() + 3_600_000;
  expect((await post(['contact:1'], { sendAt: Date.now() - 1000 })).status).toBe(400);
  expect((await post(['contact:1'], { sendAt: Date.now() + 61 * 86_400_000 })).status).toBe(400);
  expect((await post(['contact:1', 'contact:2'], { id: 'planned-one', sendAt: soon })).status).toBe(200);
  expect((await post(['contact:1'], { id: 'planned-two', sendAt: soon + 1000, text: '取消的' })).status).toBe(200);
  await flush();
  await resumeBroadcasts();
  expect(sent).toEqual([]);
  expect((await state()).broadcasts.slice(0, 2).map((x: any) => [x.id, x.status, x.startsAt])).toEqual([['planned-one', 'planned', soon], ['planned-two', 'planned', soon + 1000]]);
  // 约着的不挡现在发的
  expect((await post(['contact:3'])).status).toBe(200);
  await flush();
  expect(sent.map((x) => x.to)).toEqual(['3']);
  session.id = 'bob';
  expect((await act('planned-two', 'stop')).status).toBeGreaterThanOrEqual(403);
  session.id = 'alice';
  expect((await act('planned-two', 'stop')).status).toBe(200);
  expect((await state()).broadcasts.map((x: any) => x.id)).not.toContain('planned-two');
  sent = [];
  await db.execute("UPDATE broadcasts SET started_at = ?, lease_until = ? WHERE id = 'planned-one'", [Date.now() - 1000, Date.now() - 1000]);
  await Promise.all([resumeBroadcasts(), resumeBroadcasts()]);
  expect(sent.map((x) => x.to).sort()).toEqual(['1', '2']);
  sent = [];
  await post(['contact:1'], { id: 'planned-late', sendAt: soon });
  await db.execute("UPDATE broadcasts SET started_at = ? WHERE id = 'planned-late'", [Date.now() - 13 * 3_600_000]);
  await resumeBroadcasts();
  expect(sent).toEqual([]);
  expect((await state()).broadcasts.find((x: any) => x.id === 'planned-late')).toMatchObject({ status: 'stopped', reason: 'late' });
});

it('约了很多次时，正在发的照样看得到；太多了不再收；名单没写完不算约好', async () => {
  const day = (i: number) => Date.now() + (i + 1) * 86_400_000;
  for (let i = 0; i < 20; i++) expect((await post(['contact:1'], { sendAt: day(i) })).status).toBe(200);
  expect((await post(['contact:1'], { sendAt: day(30) })).status).toBe(429);
  expect((await post(['contact:2'], { id: 'send-now' })).status).toBe(200);
  const { broadcasts } = await state();
  expect(broadcasts.find((x: any) => x.id === 'send-now')?.status).toBe('sending');
  expect(broadcasts.filter((x: any) => x.status === 'planned')).toHaveLength(20);
  await db.execute("DELETE FROM broadcasts WHERE status = 'planned'");
  await post(['contact:1'], { id: 'half-written', sendAt: day(0) });
  await db.execute("UPDATE broadcasts SET lease_until = ?, started_at = ? WHERE id = 'half-written'", [Date.now() + 60_000, Date.now() - 1000]);
  await db.execute("DELETE FROM broadcast_targets WHERE broadcast_id = 'half-written'");
  sent = [];
  await resumeBroadcasts();
  expect((await state()).broadcasts.map((x: any) => x.id)).not.toContain('half-written');
  expect((await post(['contact:1'], { id: 'half-written', sendAt: day(0) })).status).toBe(409);
  await db.execute("UPDATE broadcasts SET lease_until = 5 WHERE id = 'half-written'");
  expect((await post(['contact:1'], { id: 'half-written', sendAt: day(0) })).status).toBe(200);
  expect((await state()).broadcasts.find((x: any) => x.id === 'half-written').counts.todo).toBe(1);
});

it('认得出退订的说法，不误伤普通的话', () => {
  for (const x of ['退订', '「退订」', 'td', 'Stop!!', 'UNSUBSCRIBE', '/stop', 'STOP please', 'stop it', 'stop sending me these messages', '取消订阅', '退訂', '取消訂閱', '退订，谢谢', '回复退订', '别发了', '不想再收到', 'stop messages', 'unsubscribe me', 'STOP ALL', '不要再发了', '请不要再给我发消息了']) expect(optOutWord(x)).toBe('leave');
  for (const x of ['重新订阅', 'subscribe please', 'resubscribe', 'START']) expect(optOutWord(x)).toBe('return');
  for (const x of ['怎么退订会员', 'stop by tomorrow', '我想订阅杂志', '/start', '不要再加糖了', '别发货了', 'stop please help', '']) expect(optOutWord(x)).toBeNull();
});

it('群发不会把等回复的人从列表里挤掉，聊天记录里能看到', async () => {
  const before = await listThreads({ id: 'tg', platform: 'telegram' });
  await post(['contact:1']);
  await flush();
  const after = await listThreads({ id: 'tg', platform: 'telegram' });
  expect(after.map((x) => [x.id, x.last.text])).toEqual(before.map((x) => [x.id, x.last.text]));
  const [last] = await store.listMessages({ platform: 'telegram', botId: 'tg', peerType: 'contact', peerId: '1' });
  expect(last).toMatchObject({ role: 'bot', broadcast: true });
  expect(await db.query("SELECT * FROM paused_chats WHERE bot_id = 'tg'")).toEqual([]);
});

it('Discord 只能发到频道，公众号不能群发，别人的机器人动不了', async () => {
  expect((await state('dc')).peers).toEqual([{ type: 'group', id: 'c1', name: '公告' }]);
  expect((await post(['contact:77'], { botId: 'dc' })).status).toBe(400);
  expect((await post(['contact:1'], { botId: 'mp' })).status).toBe(400);
  await post(['contact:1'], { id: 'alices-broadcast' });
  expect((await act('alices-broadcast', 'stop', 'dc')).status).toBe(200);
  expect((await state()).broadcasts[0].status).toBe('sending');
  session.id = 'bob';
  expect((await list(new NextRequest('http://t/api'), params())).status).toBeGreaterThanOrEqual(403);
  expect((await post(['contact:1'])).status).toBeGreaterThanOrEqual(403);
  expect((await act('alices-broadcast', 'stop')).status).toBeGreaterThanOrEqual(403);
});
