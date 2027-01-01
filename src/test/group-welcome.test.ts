import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** 迎接新人：从平台推来的原始内容开始，走完整条流水线，看最后发给平台什么 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-welcome-'));
const state = vi.hoisted(() => ({ user: 'owner', work: [] as Promise<unknown>[] }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void state.work.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: state.user, permissions: ['bots:read', 'bots:create', 'bots:update', 'bots:delete'] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/http/platform-fetch', () => ({
  platformFetch: async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const call = { path, method: path.split('/').pop()!, body: init?.body ? JSON.parse(String(init.body)) : {} };
    if (path.includes('getAppAccessToken')) return Response.json({ access_token: 't', expires_in: 7200 });
    calls.push(call);
    return reply(call);
  },
}));

type Call = { path: string; method: string; body: Record<string, any> };
let calls: Call[] = [];
let reply: (call: Call) => Response;
let greeting: typeof import('@/lib/groups/welcome').greeting;
let isRight: typeof import('@/lib/groups/welcome').isRight;
let db: typeof import('@/lib/data-layer').db;
const ok = (call: Call) => Response.json(call.path.startsWith('/bot') ? { ok: true, result: { message_id: 9 } } : { id: 'x' });
const config = (platform: string) => ({ id: platform, name: '小管家', platform, enabled: true, config: { accessToken: '1:x', appId: '1', secret: 's', appSecret: 's', token: 't', botToken: 't', publicKey: 'p', applicationId: '1' }, ownerId: 'owner', createdAt: 1, updatedAt: 1 });
const OWNER = '999';

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['owner', 'stranger']) await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']);
  const { saveBot } = await import('@/lib/persistence/data');
  for (const p of ['telegram', 'qq', 'discord']) await saveBot(config(p) as never);
  await import('@/adapters');
  ({ greeting, isRight } = await import('@/lib/groups/welcome'));
});
/** 计数都在 KV 里，每条测试用不同的群和人 */
let n = 100;
let G = '';
let U = 0;
beforeEach(async () => {
  state.user = 'owner';
  calls = [];
  reply = ok;
  G = `-${++n}`;
  U = n;
  for (const t of ['communities', 'community_settings', 'community_members', 'messages', 'bot_settings', 'bot_canvases']) await db.execute(`DELETE FROM ${t}`);
  const { updateBotSettings } = await import('@/lib/bots/bot-settings');
  for (const p of ['telegram', 'qq', 'discord']) await updateBotSettings(p, (old) => ({ ...old, notifyTo: { type: 'private', id: OWNER, name: '老板' } }));
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const set = async (bot: string, patch: object, card: 'welcome' | 'cleanup' = 'welcome') =>
  (await import('@/lib/groups/settings')).saveGroupSettings(bot, '', card, patch as Record<string, unknown>);
const botOf = async (platform: string) => (await import('@/core')).adapterRegistry.get(platform)!.getOrCreateBot(config(platform) as never);
const run = async (platform: string, body: object) => {
  const { adapterRegistry } = await import('@/core');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const event = (await adapterRegistry.get(platform)!.parseEvent(platform, body as never, {} as never))!;
  await runWebhookFlowPipeline({ platform, botId: platform, event, bot: await botOf(platform), traceId: 't' });
};
const chat = () => ({ id: Number(G), type: 'supergroup', title: '读书群' });
const person = (id: number, first_name: string) => ({ id, first_name, is_bot: false });
let update = 0;
const tgJoin = (...people: object[]) => run('telegram', { update_id: ++update, message: { message_id: ++update, date: Math.floor(Date.now() / 1000), chat: chat(), from: people[0], new_chat_members: people } });
const tgApply = (first_name = '小李') => run('telegram', { update_id: ++update, chat_join_request: { chat: chat(), from: person(U, first_name), user_chat_id: U, date: 1 } });
const tgSay = (text: string) => run('telegram', { update_id: ++update, message: { message_id: ++update, date: Math.floor(Date.now() / 1000), chat: { id: U, type: 'private' }, from: person(U, '小李'), text } });
const sentTo = (id: string | number) => calls.filter((c) => c.method === 'sendMessage' && String(c.body.chat_id) === String(id)).map((c) => String(c.body.text));
const did = (method: string) => calls.filter((c) => c.method === method);

describe('答案', () => {
  it('说到就算对，标点、全角和大小写不影响；数字要完整', () => {
    for (const [said, answer] of [['我是从小红书上看到的！', '小红书'], ['小 红 书', '小红书'], ['ＡＢＣ', 'abc'], ['是 12 楼', '12'], ['3.5', '3.5'], ['C++', 'c++']]) expect(isRight(said, [answer]), said).toBe(true);
    for (const [said, answer] of [['10', '1'], ['3.5', '3'], ['abcd', 'abc'], ['', '小红书'], ['小红书'.repeat(100), '小红书'], ['！', '？']]) expect(isRight(said, [answer]), said).toBe(false);
  });
  it('否定、把可能的都写上、夹带广告的不算对；平常的说法照样通过', () => {
    for (const said of ['老周', '是老周吧', '群主叫老周', '老 周', '应该是老周吧？', '没错，是老周', '你好，老周', '别人告诉我是老周', '我不太记得了，老周', '群主是老周，麻烦通过一下', '不好意思，老周', '我想进群学习，老周介绍的']) expect(isRight(said, ['老周']), said).toBe(true);
    for (const said of ['不是老周', '肯定不是老周', '我觉得不应该是老周', '老周不是', '老王老李老张老周周叔张三李四', '老王、老李、老周', '老王 老李 老张 老周', '老周或者老王', '老周。加微信abc123赚钱', '老周 vx 888', '老周 t.me/abc', '老周 12345678']) expect(isRight(said, ['老周']), said).toBe(false);
    expect(isRight('老王老李张三周叔李四', ['周叔'])).toBe(false);
    for (const said of ['我是从小红书上看到的', '朋友在小红书上刷到推荐给我的', '小红书、朋友', '微信群里朋友说的']) expect(isRight(said, ['小红书', '朋友']), said).toBe(true);
    for (const said of ['newsletter', 'I found you through the newsletter last week', 'The newsletter!']) expect(isRight(said, ['newsletter']), said).toBe(true);
    for (const said of ['not the newsletter', 'facebook twitter google reddit newsletter', "it isn't the newsletter"]) expect(isRight(said, ['newsletter']), said).toBe(false);
    expect(isRight('老周 兼职', ['老周'], ['兼职'])).toBe(false);
    expect(isRight('微信', ['微信'])).toBe(true);
  });
  it('很短的答案要更准；不会因为否定、多写几个或别的字母文字碰对', () => {
    for (const [said, answer] of [['是的！', '是'], ['选 B', 'b'], ['朋友介绍的', '朋友'], ['5 个', '5'], ['Да!', 'да'], ['b站看到的', 'B站'], ['친구가 알려줬어요', '친구']]) expect(isRight(said, [answer]), said).toBe(true);
    for (const [said, answer] of [['不是', '是'], ['是不是啊', '是'], ['1 2 3 4 5 6 7', '5'], ['a b c d', 'b'], ['когда', 'да'], ['不同意', '同意'], ['caféine', 'café']]) expect(isRight(said, [answer]), said).toBe(false);
  });
});

describe('欢迎语', () => {
  it('称呼放在写了名字的地方；违禁词和网址的名字不念', () => {
    expect(greeting('你好 {名字}，看群规', [{ id: '7', name: '小李' }], [])).toEqual([{ type: 'text', data: { text: '你好 ' } }, { type: 'at', data: { userId: '7', name: '小李' } }, { type: 'text', data: { text: '，看群规' } }]);
    expect(greeting('欢迎', [{ id: '7', name: '加V看片 spam.com' }], [])).toEqual([{ type: 'text', data: { text: '新朋友 欢迎' } }]);
    expect(greeting('Welcome', [{ id: '7', name: '博彩群主' }], ['博彩'])).toEqual([{ type: 'text', data: { text: 'new member Welcome' } }]);
    expect(greeting('欢迎', [{ id: 'M' }], ['博彩'])[0]).toEqual({ type: 'at', data: { userId: 'M' } });
  });

  it('一分钟内只发一条；一次进来很多人只称呼前几个', async () => {
    await set('telegram', { enabled: true, text: '欢迎，先看群规' });
    await tgJoin(...Array.from({ length: 7 }, (_, i) => person(i + 1, `人${i + 1}`)));
    expect(sentTo(G)).toEqual(['@人1 @人2 @人3 @人4 @人5 等 7 人 欢迎，先看群规']);
    await tgJoin(person(8, '人8'));
    expect(sentTo(G)).toHaveLength(1);
  });

  it('没发出去时，下一个人来再试，并检查权限', async () => {
    await set('telegram', { enabled: true, text: '欢迎' });
    reply = (c) => (c.method === 'sendMessage' ? Response.json({ ok: false, description: 'Forbidden' }, { status: 403 }) : ok(c));
    await tgJoin(person(1, '甲'));
    expect(calls.some((c) => c.method === 'getChatMember')).toBe(true);
    reply = ok;
    calls = [];
    await tgJoin(person(2, '乙'));
    expect(sentTo(G)).toEqual(['@乙 欢迎']);
  });

  it('短时间来了很多批人：停发，只告诉主人一次', async () => {
    await set('telegram', { enabled: true, text: '欢迎' });
    for (let i = 1; i <= 25; i++) await tgJoin(person(i, `号${i}`));
    expect(sentTo(G)).toHaveLength(1);
    expect(sentTo(OWNER)).toEqual([expect.stringContaining('「读书群」短时间里进来了很多人')]);
  });

  it('关了欢迎语或没写时不发', async () => {
    await set('telegram', { enabled: true, greet: false, text: '欢迎' });
    await tgJoin(person(1, '甲'));
    await set('telegram', { greet: true, text: '' });
    await tgJoin(person(2, '乙'));
    expect(sentTo(G)).toEqual([]);
  });

  it('QQ 没有名字，用 Markdown @ 他', async () => {
    await set('qq', { enabled: true, text: '欢迎' });
    await run('qq', { id: 'GROUP_MEMBER_ADD:a', op: 0, t: 'GROUP_MEMBER_ADD', d: { group_openid: `G${n}`, member_openid: 'M', timestamp: 1 } });
    expect(calls.find((c) => c.path.endsWith(`/v2/groups/G${n}/messages`))?.body).toMatchObject({ msg_type: 2, markdown: { content: '<qqbot-at-user id="M" /> 欢迎' } });
  });
});

describe('Telegram 入群申请', () => {
  const review = { enabled: true, review: true, question: '从哪里知道我们的？', answers: ['小红书', '朋友'] };

  it('私聊问，答对通过；之后的话照常回答', async () => {
    await set('telegram', review);
    await tgApply();
    expect(sentTo(U)).toEqual([expect.stringContaining('你申请加入「读书群」，请先回答：\n从哪里知道我们的？')]);
    await tgSay('朋友介绍的');
    expect(did('approveChatJoinRequest')[0].body).toEqual({ chat_id: G, user_id: U });
    expect(sentTo(U).at(-1)).toContain('已经通过');
    calls = [];
    await tgSay('朋友');
    expect(calls).toEqual([]);
  });

  it('错三次转给主人，再申请也不再问，一天只再提醒一次', async () => {
    await set('telegram', review);
    await tgApply();
    for (const x of ['抖音', '不知道', '看 spam.com @all']) await tgSay(x);
    expect(sentTo(U).slice(1)).toEqual([expect.stringContaining('还可以答 2 次'), expect.stringContaining('还可以答 1 次'), expect.stringContaining('已经转给管理员')]);
    expect(sentTo(OWNER)).toEqual([expect.stringContaining('小李申请加入「读书群」，答了 3 次都不对')]);
    expect(sentTo(OWNER)[0]).not.toMatch(/spam\.com|@/);
    expect(did('approveChatJoinRequest')).toEqual([]);
    calls = [];
    await tgApply();
    expect(sentTo(U)).toEqual([expect.stringContaining('这次由管理员来处理')]);
    expect(sentTo(OWNER)).toEqual([expect.stringContaining('之前答错过')]);
    calls = [];
    await tgApply();
    await tgSay('小红书');
    expect(calls).toEqual([]);
  });

  it('管理员已经让他进来了：说的话照常回答，不当成答案', async () => {
    await set('telegram', review);
    await tgApply();
    await tgJoin(person(U, '小李'));
    calls = [];
    await tgSay('订位');
    await tgSay('小红书');
    expect(calls).toEqual([]);
  });

  it('在问别的事、隔了很久时照常回答，不算答错；之后答对仍然通过', async () => {
    await set('telegram', review);
    await tgApply();
    calls = [];
    await tgSay('请问怎么订位');
    expect(calls).toEqual([]);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    await tgSay('在店里');
    expect(calls).toEqual([]);
    await tgSay('小红书');
    clock.mockRestore();
    expect(did('approveChatJoinRequest')).toHaveLength(1);
  });

  it('主人正在和他聊时不插话', async () => {
    await set('telegram', review);
    await tgApply();
    calls = [];
    const { pauseChat } = await import('@/lib/bots/bot-settings');
    await pauseChat('telegram', { platform: 'telegram', botId: 'telegram', peerType: 'contact', peerId: String(U) } as never, Date.now() + 3_600_000);
    await tgSay('抖音');
    expect(did('sendMessage').filter((c) => String(c.body.chat_id) === String(U))).toEqual([]);
  });

  it('同时发来两句对的，只通过一次，不误报', async () => {
    await set('telegram', review);
    await tgApply();
    let times = 0;
    reply = (c) => (c.method === 'approveChatJoinRequest' && ++times > 1 ? Response.json({ ok: false, description: 'x' }, { status: 400 }) : ok(c));
    await Promise.all([tgSay('小红书'), tgSay('朋友')]);
    expect(did('approveChatJoinRequest')).toHaveLength(1);
    expect(sentTo(OWNER)).toEqual([]);
  });

  it('同时申请两个群，两个都能答', async () => {
    await set('telegram', review);
    const other = `${G}888`;
    const here = G;
    const first = tgApply();
    G = other;
    await Promise.all([first, tgApply()]);
    await tgSay('小红书');
    await tgSay('小红书');
    expect(did('approveChatJoinRequest').map((c) => c.body.chat_id).sort()).toEqual([here, other].sort());
  });

  it('一个群的申请太多，不影响另一个群', async () => {
    await set('telegram', review);
    const busy = G;
    for (let i = 0; i < 25; i++) {
      U = 50_000 + i;
      await tgApply();
    }
    expect(did('sendMessage').filter((c) => String(c.body.text).includes('请先回答'))).toHaveLength(20);
    G = `${busy}999`;
    U = 60_000;
    await tgApply();
    expect(sentTo(U)).toEqual([expect.stringContaining('请先回答')]);
  });

  it('没写好问题、平时说话、关掉以后都不插手', async () => {
    await set('telegram', { ...review, question: '' });
    await tgApply();
    expect(calls).toEqual([]);
    await set('telegram', review);
    await tgApply();
    calls = [];
    await set('telegram', { review: false });
    await tgSay('小红书');
    expect(calls).toEqual([]);
  });

  it('私聊不到、通过不了时告诉主人', async () => {
    await set('telegram', review);
    reply = (c) => (String(c.body.chat_id) === String(U) ? Response.json({ ok: false, description: 'Forbidden' }, { status: 403 }) : ok(c));
    await tgApply();
    expect(sentTo(OWNER)).toEqual([expect.stringContaining('没能私聊他')]);
    reply = (c) => (c.method === 'approveChatJoinRequest' ? Response.json({ ok: false, description: 'x' }, { status: 400 }) : ok(c));
    await tgApply();
    await tgSay('小红书');
    expect(sentTo(U).at(-1)).toContain('还要等管理员');
    expect(sentTo(OWNER).at(-1)).toContain('没能通过');
  });

  it('关了自动回复也照样审批', async () => {
    await set('telegram', review);
    await (await import('@/lib/bots/bot-settings')).setBotPaused('telegram', true);
    await tgApply();
    await tgSay('小红书');
    expect(did('approveChatJoinRequest')).toHaveLength(1);
  });
});

describe('QQ 入群申请', () => {
  let q = 0;
  const apply = (answer: string, more: object = {}) =>
    run('qq', { id: `GROUP_JOIN_REQUEST:${++q}`, op: 0, t: 'GROUP_JOIN_REQUEST', d: { group_openid: `G${n}`, member_openid: 'M', join_request_id: String(q), username: '小李', apply_at: '2027-01-01T00:00:00Z', verify_info: { method: 'admin_review_qa', review_qa_list: [{ question: '从小红书来的吗', answer }] }, ...more } });
  const decisions = () => calls.filter((c) => c.path.includes('/approval_join_request/')).map((c) => c.body);

  it('只看回答的部分；错了拒绝并写明问题，第三次留给主人', async () => {
    await set('qq', { enabled: true, review: true, question: '从哪来', answers: ['小红书'] });
    for (const x of ['抖音', '微博', '不知道', '小红书']) await apply(x);
    expect(decisions()).toEqual([1, 2].map(() => expect.objectContaining({ op: 'decline', reject_reason: '请在申请里回答：从哪来' })));
    expect(calls.filter((c) => c.path.endsWith(`/v2/users/${OWNER}/messages`))).toHaveLength(2);
  });

  it('附言里连问题一起写着时只看答案；夹带联系方式的不放行', async () => {
    await set('qq', { enabled: true, review: true, question: '群主叫什么', answers: ['老周'] });
    await apply('', { verify_info: { method: 'x', verify_message: '问题：群主姓王还是姓李还是别的什么\n答案：老周' } });
    expect(decisions()).toEqual([expect.objectContaining({ op: 'approve' })]);
    await apply('老周。加微信abc123赚钱');
    expect(decisions().at(-1)).toMatchObject({ op: 'decline' });
  });

  it('答对通过；被邀请的不处理', async () => {
    await set('qq', { enabled: true, review: true, answers: ['小红书'] });
    await apply('', { apply_source: 'invited' });
    expect(decisions()).toEqual([]);
    await apply('小红书');
    expect(decisions()).toEqual([expect.objectContaining({ op: 'approve' })]);
  });
});

describe('发到群里看看', () => {
  const post = async (bot: string, body: object) => {
    const { POST } = await import('@/app/api/bots/[bot_id]/groups/welcome/route');
    const res = await POST(new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ bot_id: bot }) });
    return { status: res.status, body: await res.json() };
  };
  const add = (bot: string) => db.execute('INSERT INTO communities (bot_id, community_id, name, active, created_at) VALUES (?, ?, ?, 1, 1)', [bot, G, '读书群']);

  it('只发到机器人在的群，别人的机器人用不了；发不出去说明原因', async () => {
    expect((await post('telegram', { communityId: G, text: '欢迎' })).status).toBe(404);
    await add('telegram');
    expect((await post('telegram', { communityId: G, text: '欢迎' })).status).toBe(200);
    expect(sentTo(G)).toEqual(['新朋友 欢迎']);
    expect((await post('telegram', { communityId: G, text: ' ' })).status).toBe(400);
    reply = () => Response.json({ ok: false, description: 'not enough rights' }, { status: 400 });
    expect((await post('telegram', { communityId: G, text: '欢迎' })).body.error).toContain('not enough rights');
    state.user = 'stranger';
    expect((await post('telegram', { communityId: G, text: '欢迎' })).status).toBeGreaterThanOrEqual(403);
  });

  it('Discord 发到系统消息频道，没有设时说清楚', async () => {
    await add('discord');
    let channel: string | null = null;
    reply = (c) => Response.json(c.path.endsWith(`/guilds/${G}`) ? { id: G, name: '服务器', owner_id: '1', roles: [], system_channel_id: channel } : { id: 'x', name: '大厅' });
    expect((await post('discord', { communityId: G, text: '欢迎' })).body.error).toContain('系统消息频道');
    channel = '55';
    G = `-${++n}`;
    await add('discord');
    expect((await post('discord', { communityId: G, text: '欢迎' })).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ path: expect.stringContaining('/channels/55/messages'), body: { content: '新朋友 欢迎' } });
  });
});
