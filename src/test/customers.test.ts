import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';
import type { JobContext } from '@/core/flow/types';
import { angryWord, takeMark } from '@/lib/bots/reply-marks';
import { blanksIn, fillName, findContact } from '@/lib/customers/text';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-customers-'));
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));
const safeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

let db: typeof import('@/lib/data-layer').db;
let profile: typeof import('@/lib/customers/profile');
let modelId = '';
const says = (content: string) => async () => Response.json({ choices: [{ message: { content } }] });
const asked = () => JSON.parse(safeFetch.mock.calls.at(-1)![1].body).messages.map((m: { content: string }) => m.content).join('\n');

type Handler = (r: NextRequest, c: { params: Promise<never> }) => Promise<Response>;
async function call(handler: unknown, method: string, body?: unknown, params: object = {}, query = '') {
  const res = await (handler as Handler)(new NextRequest(`http://x/api${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), {
    params: Promise.resolve({ bot_id: 'b1', ...params } as never),
  });
  return { status: res.status, body: await res.json() };
}
async function said(peerId: string, role: 'user' | 'bot', content: string, at = Date.now()) {
  await db.execute("INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES (?, 'telegram', 'b1', ?, 'contact', ?, ?, ?)", [
    crypto.randomUUID(),
    peerId,
    role,
    content,
    new Date(at).toISOString(),
  ]);
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  profile = await import('@/lib/customers/profile');
  state.user.permissions = [...SYSTEM_ROLES.MEMBER.permissions];
  const data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) await db.execute('INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [id, id, '2026-01-01', '2026-01-01']);
  for (const id of ['b1', 'b2']) await data.saveBot({ id, platform: 'telegram', name: id, enabled: true, config: {}, ownerId: 'alice', createdAt: 1, updatedAt: 1 } as BotConfig);
  const vendor = await data.saveLlmVendorProfile('alice', { vendorKind: 'openai', name: 'n', apiBaseUrl: 'https://llm.test', apiKey: 'k' });
  modelId = (await data.saveLlmVendorModel('alice', { profileId: vendor.id, modelId: 'm', displayName: 'm' })).id;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  state.user.id = 'alice';
  safeFetch.mockReset();
  for (const table of ['customer_profiles', 'customer_tags', 'quick_phrases', 'messages', 'waiting_chats', 'contacts', 'bot_documents']) await db.execute(`DELETE FROM ${table}`);
});

it('同时填几项时互不覆盖；机器人问到的不盖掉主人填的，空值也不清掉', async () => {
  const set = (key: string, value: string, source: 'owner' | 'bot') => profile.setField('b1', 'u', { key, label: '', value, source });
  await Promise.all(['phone', 'email', 'address', 'birthday'].map((key) => set(key, key, 'bot')));
  expect((await profile.getProfile('b1', 'u')).fields.map((f) => f.key).sort()).toEqual(['address', 'birthday', 'email', 'phone']);
  await set('phone', '主人填的', 'owner');
  expect(await set('phone', '机器人问的', 'bot')).toBe(false);
  expect(await set('email', '', 'bot')).toBe(false);
  await set('address', '', 'owner');
  const { fields } = await profile.getProfile('b1', 'u');
  expect(fields.find((f) => f.key === 'phone')?.value).toBe('主人填的');
  expect(fields.find((f) => f.key === 'email')?.value).toBe('email');
  expect(fields.some((f) => f.key === 'address')).toBe(false);
});

it('资料接口：只有机器人的主人能看能改，内容太长时说明原因', async () => {
  const route = await import('@/app/api/chat/customer/route');
  const patch = (change: object) => call(route.PATCH, 'PATCH', { bot_id: 'b1', peer_id: 'u', ...change });
  expect((await patch({ remark: ' 陈小雨 ', addTag: '老客户' })).body.profile).toMatchObject({ remark: '陈小雨', tags: ['老客户'] });
  expect((await patch({ note: 'x'.repeat(3000) })).status).toBe(400);
  expect((await patch({ field: { key: 'other', value: 'x' } })).status).toBe(400);
  const got = await call(route.GET, 'GET', undefined, {}, '?bot_id=b1&peer_id=u');
  expect(got.body).toMatchObject({ profile: { remark: '陈小雨' }, knownTags: ['老客户'], visits: [] });
  state.user.id = 'bob';
  expect((await patch({ remark: 'x' })).status).toBeGreaterThanOrEqual(403);
  expect((await call(route.GET, 'GET', undefined, {}, '?bot_id=b1&peer_id=u')).status).toBeGreaterThanOrEqual(403);
  expect((await profile.getProfile('b1', 'u')).remark).toBe('陈小雨');
});

it('按标签找人，只在同一个机器人里找；标签满了不再加', async () => {
  await profile.addTag('b1', 'u1', '团购');
  await profile.addTag('b1', 'u2', '自取');
  await profile.addTag('b2', 'u3', '团购');
  expect(await profile.peersWithTags('b1', ['团购'])).toEqual(['u1']);
  expect((await profile.peersWithTags('b1', ['团购', '自取'])).sort()).toEqual(['u1', 'u2']);
  expect(await profile.peersWithTags('b1', [])).toEqual([]);
  for (let i = 0; i < 19; i++) expect(await profile.addTag('b1', 'u1', `t${i}`)).toBe(true);
  expect(await profile.saveProfile('b1', 'u1', { addTag: '再加' })).toBe(false);
});

it('隔 6 小时以上再说话算又来一次', async () => {
  const hour = 3600_000;
  for (const [ago, text] of [[50, '第一次'], [49, '接着说'], [10, '第二次'], [1, '第三次']] as const) await said('u', 'user', text, Date.now() - ago * hour);
  expect((await profile.listVisits('telegram', 'b1', 'u')).map((v) => v.text)).toEqual(['第一次', '第二次', '第三次']);
});

it('会话里显示备注名，也能按标签查到；平台的名字另外给出', async () => {
  const { listThreads } = await import('@/lib/chat/threads');
  const { platformName } = await import('@/lib/chat/peer-name');
  const bot = { id: 'b1', platform: 'telegram' };
  await said('u', 'user', '在吗');
  await db.execute("INSERT INTO contacts (platform, bot_id, peer_id, name, updated_at) VALUES ('telegram', 'b1', 'u', 'Xiaoyu', '2026-01-01')");
  await profile.saveProfile('b1', 'u', { remark: '难缠的陈小雨', addTag: '老客户' });
  const [thread] = await listThreads(bot);
  expect(thread).toMatchObject({ name: '难缠的陈小雨', nick: 'Xiaoyu', unnamed: false });
  // 发给对方的话里不能出现备注名
  expect(await platformName(bot, 'u')).toBe('Xiaoyu');
  for (const words of ['老客', 'xiaoyu', '难缠']) expect((await listThreads(bot, words)).map((x) => x.id)).toEqual(['u']);
  expect(await listThreads(bot, '团购')).toEqual([]);
});

it('话术能加、改、删，别的机器人的改不到', async () => {
  const list = await import('@/app/api/bots/[bot_id]/phrases/route');
  const one = await import('@/app/api/bots/[bot_id]/phrases/[phrase_id]/route');
  const { body } = await call(list.POST, 'POST', { phrases: [{ group: '发货', title: '单号', content: '{称呼}，单号【单号】' }] });
  const id = body.phrases[0].id;
  await call(one.PUT, 'PUT', { group: '', title: '改到', content: 'x' }, { bot_id: 'b2', phrase_id: id });
  await call(one.DELETE, 'DELETE', undefined, { bot_id: 'b2', phrase_id: id });
  expect((await call(list.GET, 'GET')).body).toMatchObject({ canAskAi: true, phrases: [{ title: '单号', group: '发货' }] });
  expect((await call(one.PUT, 'PUT', { title: '', content: '' }, { phrase_id: id })).status).toBe(400);
  expect((await call(one.DELETE, 'DELETE', undefined, { phrase_id: id })).body.phrases).toEqual([]);
  state.user.id = 'bob';
  expect((await call(list.GET, 'GET')).status).toBeGreaterThanOrEqual(403);
});

it('帮我拟一条：带上资料和称呼，去掉标记，备注不给 AI 看，也不会发出去', async () => {
  const { saveDocument } = await import('@/lib/bots/knowledge');
  const { POST } = await import('@/app/api/chat/draft/route');
  await saveDocument('b1', { name: '发货说明', content: '下单后 3 天内发货' });
  await said('u', 'user', '什么时候发货');
  await profile.saveProfile('b1', 'u', { remark: '难缠', note: '欠过钱' });
  const draft = (extra = {}) => call(POST, 'POST', { bot_id: 'b1', peer_id: 'u', peer_type: 'contact', call_name: '小雨', ...extra });
  safeFetch.mockImplementation(says('小雨，【时间】前发出。\n[[FROM: 发货说明]]'));
  expect((await draft()).body).toEqual({ text: '小雨，【时间】前发出。', source: '发货说明', unsure: false });
  expect(asked()).toContain('下单后 3 天内发货');
  expect(asked()).toContain('什么时候发货');
  expect(asked()).not.toMatch(/难缠|欠过钱/);
  safeFetch.mockImplementation(says('我去问一下。\n[[NO_ANSWER: 有没有无麸质]]'));
  expect((await draft({ style: 'shorter', previous: '上一版的话' })).body).toEqual({ text: '我去问一下。', source: null, unsure: true });
  expect(asked()).toContain('上一版的话');
  expect(await db.query("SELECT id FROM messages WHERE role = 'bot'")).toEqual([]);
  safeFetch.mockImplementation(async () => new Response('no', { status: 401 }));
  expect((await draft()).status).toBe(502);
  state.user.id = 'bob';
  expect((await draft()).status).toBeGreaterThanOrEqual(403);
});

it('整理大概情况后存进资料；没聊过时不问 AI', async () => {
  const { POST } = await import('@/app/api/chat/customer/summary/route');
  const run = () => call(POST, 'POST', { bot_id: 'b1', peer_id: 'u' });
  expect((await run()).status).toBe(400);
  expect(safeFetch).not.toHaveBeenCalled();
  await said('u', 'user', '要 60 份礼盒');
  safeFetch.mockImplementation(says('想要 60 份礼盒，等报价。'));
  expect((await run()).body.profile).toMatchObject({ summary: '想要 60 份礼盒，等报价。' });
});

it('平时回答时顺便看出对方着急：标出来并记下原因，标记不发给对方', async () => {
  const { executeLlmAgent } = await import('@/core/flow/step-handlers/llm-agent');
  const { listThreads } = await import('@/lib/chat/threads');
  const { markWaiting } = await import('@/lib/chat/waiting');
  const reply = async (extra: object, config: object) => {
    const event = { type: 'message', subType: 'private', platform: 'telegram', botId: 'b1', sender: { userId: 'u' }, content: [], rawContent: '到底发没发', ...extra };
    const context = { variables: {}, bot: { id: 'b1', ownerId: 'alice', startTyping: () => () => undefined }, flow: { id: 'f', ownerId: 'alice' }, event } as unknown as JobContext;
    await executeLlmAgent({ type: 'llm_agent', config: { modelId, systemPrompt: '你是客服', userPrompt: '到底发没发', ...config } } as never, context, async () => ({ ok: true, payload: '' }));
    return context.variables.llmReply;
  };
  safeFetch.mockImplementation(says('马上去催。\n[[UPSET: 催了 3 次发货]]'));
  await said('u', 'user', '到底发没发');
  // 群里和没有要求时不看，但标记一样要去掉
  expect(await reply({ subType: 'group', groupId: 'g' }, { askOwner: true })).toBe('马上去催。');
  expect(asked()).not.toContain('UPSET');
  expect(await reply({}, {})).toBe('马上去催。');
  expect((await listThreads({ id: 'b1', platform: 'telegram' }))[0].waiting).not.toBe('upset');

  expect(await reply({}, { askOwner: true })).toBe('马上去催。');
  expect(asked()).toContain('UPSET');
  // 着急比别的原因更要紧
  await markWaiting('b1', { peerType: 'contact', peerId: 'u' }, 'unsure');
  const [thread] = await listThreads({ id: 'b1', platform: 'telegram' });
  expect(thread).toMatchObject({ waiting: 'upset', mood: { why: '催了 3 次发货' } });
  expect(thread.waitingSince).toBeGreaterThan(0);
});

it('点错“不用回了”能放回去，原来停着的机器人也接着停', async () => {
  const { PUT } = await import('@/app/api/chat/handled/route');
  const { markWaiting } = await import('@/lib/chat/waiting');
  const { listThreads } = await import('@/lib/chat/threads');
  const peer = { peerType: 'contact', peerId: 'u' } as const;
  const put = (extra = {}) => call(PUT, 'PUT', { bot_id: 'b1', peer_id: 'u', peer_type: 'contact', ...extra });
  const now = async () => (await listThreads({ id: 'b1', platform: 'telegram' }))[0];
  await said('u', 'user', '有人吗', Date.now() - 60_000);
  await markWaiting('b1', peer, 'human');
  await put();
  expect((await now()).waiting).toBeNull();
  const until = Date.now() + 60_000;
  await put({ undo: { reason: 'human', paused_until: until } });
  expect(await now()).toMatchObject({ waiting: 'human', pausedUntil: until });
  // 等了多久不从头算
  const since = Date.now() - 50_000;
  await put();
  await put({ undo: { reason: 'human', paused_until: null, since } });
  expect(await now()).toMatchObject({ waiting: 'human', waitingSince: since });
  // 这会儿对方又发火了，不能盖掉
  await put();
  await markWaiting('b1', peer, 'upset');
  await put({ undo: { reason: 'new', paused_until: null } });
  expect((await now()).waiting).toBe('upset');
  await put();
  await put({ undo: { reason: 'new', paused_until: null } });
  expect(await now()).toMatchObject({ waiting: 'new', pausedUntil: null });
  expect((await put({ undo: { reason: 'done', paused_until: null } })).status).toBe(400);
});

it('过期的聊天删掉后，AI 整理的也去掉，主人填的留着', async () => {
  await profile.saveProfile('b1', 'u', { note: '老客户' });
  await profile.saveSummary('b1', 'u', '问过发货');
  await profile.forgetOldTalk('b1', Date.now() - 1000);
  expect((await profile.getProfile('b1', 'u')).summary).toBe('问过发货');
  await profile.forgetOldTalk('b1', Date.now() + 1000);
  expect(await profile.getProfile('b1', 'u')).toMatchObject({ summary: '', summaryAt: 0, note: '老客户' });
});

it('机器人停着时，靠字面认出发火的话', () => {
  expect(angryWord('骗子！我要投诉')).toBe('骗子');
  expect(angryWord('This is unacceptable')).toBe('unacceptable');
  for (const calm of ['怎么申请退款', '有没有垃圾袋', '在吗', 'thanks']) expect(angryWord(calm)).toBeNull();
});

it('只有标记没有内容时，也不会发出空的或带标记的话', () => {
  expect(takeMark('[[UPSET: 要投诉]]', 'UPSET')).toEqual({ content: '', text: '要投诉' });
  expect(takeMark('我们从 UPSET 店发货', 'UPSET').text).toBeNull();
  expect(takeMark('好的\n[[FROM: 发货说明]]\n[[UPSET: 急]]', 'UPSET')).toEqual({ content: '好的\n[[FROM: 发货说明]]', text: '急' });
});

it('换称呼：不知道叫什么时不留下多余的逗号', () => {
  expect(fillName('{称呼}，你好', '小雨')).toBe('小雨，你好');
  expect(fillName('{称呼}，你好', '')).toBe('你好');
  expect(fillName('{称呼}你好，请问', '')).toBe('你好，请问');
  expect(fillName('您好{称呼}，您的货发出了', '')).toBe('您好，您的货发出了');
  expect(fillName('发出了。{称呼}，记得收', '')).toBe('发出了。记得收');
  expect(fillName('Hi {name}, this is Ann', '')).toBe('Hi, this is Ann');
  // 去掉会不通顺的，留成要填的空
  expect(fillName('谢谢{称呼}的支持！', '')).toBe('谢谢【称呼】的支持！');
  expect(fillName('{name}, one moment', '$&')).toBe('$&, one moment');
  expect(blanksIn('【单号】今天到【时间】【】')).toEqual(['【单号】', '【时间】']);
});

it('认出聊天里的电话和邮箱，存过和说过不用的不再提', () => {
  const none = { values: [], ignored: [] };
  expect(findContact(['电话 138 1234-5678', '好的'], none)).toEqual({ key: 'phone', value: '138 1234-5678' });
  expect(findContact(['138 1234 5678'], { values: ['13812345678'], ignored: [] })).toBeNull();
  expect(findContact(['发到 a.b@c.com 吧'], none)).toEqual({ key: 'email', value: 'a.b@c.com' });
  expect(findContact(['a@b.com'], { values: [], ignored: ['A@b.com'] })).toBeNull();
  // 单号、身份证号里的一段不算
  expect(findContact(['单号 7713812345678900', '1998138123456780'], none)).toBeNull();
});
