import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { CopyPart, CopyResult } from '@/lib/bots/copy-setup';
import type { Graph, NodeData } from '@/lib/canvas/graph';

/** 第二个机器人不用重新设：资料一起用，回复、流程、话术和设置带一份过来 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-copy-'));
const state = vi.hoisted(() => ({ user: { id: 'owner', permissions: [] as string[] } }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));

let db: typeof import('@/lib/data-layer').db;
let data: typeof import('@/lib/persistence/data');
let auto: typeof import('@/lib/bots/auto-reply');
let store: typeof import('@/lib/canvas/store');
let settings: typeof import('@/lib/bots/bot-settings');
let knowledge: typeof import('@/lib/bots/knowledge');
let modelId: string;
let member: string[];

const call = async (handler: unknown, bot: string, method: string, body?: unknown, query = '') => {
  const request = new NextRequest(`http://test.local/api${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const res: Response = await (handler as (r: NextRequest, c: object) => Promise<Response>)(request, { params: Promise.resolve({ bot_id: bot }) });
  return { status: res.status, body: await res.json() };
};
const copy = async (parts: CopyPart[], to = 'to', from = 'from') => {
  const { POST } = await import('@/app/api/bots/[bot_id]/copy/route');
  return (await call(POST, to, 'POST', { from, parts })) as { status: number; body: CopyResult };
};
const reply = async (bot: string, body: object) => {
  const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
  const res = await call(POST, bot, 'POST', body);
  expect(res.status).toBe(200);
  return res.body.flow.id as string;
};
const botOf = async (id: string) => (await data.getBot(id))!;
const repliesOf = async (id: string) => auto.listAutoReplies(await botOf(id));
const start = (more: object = {}): NodeData => ({ kind: 'start', event: 'message', words: ['退款'], where: 'all', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 }, timezone: 'Asia/Shanghai', to: { type: 'private', id: '', name: '' }, ...more }) as NodeData;
const chain = (...nodes: NodeData[]): Graph => ({
  nodes: nodes.map((d, i) => ({ id: `n${i}`, x: i, y: 0, data: d })),
  links: nodes.slice(1).map((_, i) => ({ from: `n${i}`, out: 'out' as const, to: `n${i + 1}` })),
});
const canvas = async (bot: string, name: string, graph: Graph, enabled = true) => {
  const c = store.newCanvas({ botId: bot, ownerId: 'owner', name, enabled, graph });
  await store.insertCanvas(c);
  return c.id;
};
const say = (text: string): NodeData => ({ kind: 'reply', texts: [text] });

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  auto = await import('@/lib/bots/auto-reply');
  store = await import('@/lib/canvas/store');
  settings = await import('@/lib/bots/bot-settings');
  knowledge = await import('@/lib/bots/knowledge');
  const { SYSTEM_ROLES } = await import('@/types/auth');
  member = [...SYSTEM_ROLES.MEMBER.permissions];
  for (const id of ['owner', 'stranger']) {
    await db.execute('INSERT INTO users (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [id, id, '2026-01-01', '2026-01-01']);
  }
  const profile = await data.saveLlmVendorProfile('owner', { vendorKind: 'openai', name: 'n', apiBaseUrl: 'https://llm.test', apiKey: 'k' });
  modelId = (await data.saveLlmVendorModel('owner', { profileId: profile.id, modelId: 'm', displayName: 'm' })).id;
});
beforeEach(async () => {
  state.user = { id: 'owner', permissions: member };
  for (const table of ['bots', 'flows', 'triggers', 'jobs', 'llm_agents', 'reply_images']) await db.execute(`DELETE FROM ${table}`);
  for (const [id, platform, ownerId] of [['from', 'telegram', 'owner'], ['to', 'wechat_mp', 'owner'], ['theirs', 'telegram', 'stranger']]) {
    await data.saveBot({ id, platform, name: id, enabled: true, config: {}, ownerId, createdAt: 1, updatedAt: 1 });
  }
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('平时的回答带过来：AI 各存一份，改一边不影响另一边；这边原来的换掉', async () => {
  await reply('from', { reply: { kind: 'ai', prompt: '你是客服', modelId } });
  await reply('to', { reply: { kind: 'text', texts: ['旧的'] } });
  const { GET } = await import('@/app/api/bots/[bot_id]/copy/route');
  expect((await call(GET, 'to', 'GET', undefined, '?from=from')).body).toMatchObject({ counts: { usual: 1, cases: 0, documents: 0 }, replaces: { usual: true } });
  const { status, body } = await copy(['usual']);
  expect(status).toBe(200);
  expect(body).toEqual({ copied: { usual: 1 }, same: 0, notes: [], limit: null });
  const [mine] = await repliesOf('to');
  expect(await repliesOf('to')).toHaveLength(1);
  expect(mine).toMatchObject({ kind: 'ai', prompt: '你是客服', modelId, enabled: true, shared: false });
  const [source] = await repliesOf('from');
  expect(source).toMatchObject({ kind: 'ai', enabled: true });
  expect((source as { agentId: string }).agentId).not.toBe((mine as { agentId: string }).agentId);
});

it('特定情况和先后带过来，再来一次不重复；图片另存一份', async () => {
  const { saveReplyImage, readReplyImage } = await import('@/lib/bots/reply-images');
  const image = (await saveReplyImage(await botOf('from'), new Uint8Array([0xff, 0xd8, 0xff, 1])))!;
  const menu = await reply('from', { words: ['菜单', '价目'], reply: { kind: 'text', texts: ['看图'], extras: { image } } });
  const where = await reply('from', { words: ['地址'], where: 'private', reply: { kind: 'text', texts: ['人民路 1 号'] } });
  const refund = await canvas('from', '退款', chain(start(), say('稍等')));
  await settings.updateBotSettings('from', (old) => ({ ...old, replyOrder: [where, refund, menu] }));

  expect((await copy(['cases'])).body).toEqual({ copied: { cases: 3 }, same: 0, notes: [], limit: null });
  const mine = await repliesOf('to');
  expect(mine.map((r) => r.kind !== 'advanced' && [r.words, r.where])).toEqual(expect.arrayContaining([[['菜单', '价目'], 'all'], [['地址'], 'private']]));
  const [flow] = await store.listBotCanvases('to');
  expect(flow).toMatchObject({ name: '退款', enabled: true, ownerId: 'owner' });
  const idOf = (word: string) => mine.find((r) => r.kind !== 'advanced' && r.words.includes(word))!.id;
  expect((await settings.getBotSettings('to')).replyOrder).toEqual([idOf('地址'), flow.id, idOf('菜单')]);
  const copied = mine.find((r) => r.id === idOf('菜单')) as { extras: { image: string } };
  expect(copied.extras.image).not.toBe(image);
  expect((await copy(['cases'])).body).toEqual({ copied: {}, same: 3, notes: [], limit: null });
  // 来源删掉以后还在
  await data.deleteBot('from');
  expect(await readReplyImage(copied.extras.image)).toHaveLength(4);
});

it('流程里的人要重新选；去掉以后会管到所有人的、平台做不到的先关着', async () => {
  const boss = { type: 'private' as const, id: 'boss-id', name: '老板' };
  await canvas('from', '叫我来', chain(start({ words: ['人工'] }), say('稍等'), { kind: 'human', to: boss }));
  await canvas('from', '只对老板', chain(start({ words: [], people: [boss] }), say('老板好')));
  await canvas('from', '通知', chain(start({ words: ['报修'] }), { kind: 'notify', to: boss, text: '有人报修' }));
  await canvas('from', '等一下', chain(start({ words: ['等'] }), { kind: 'wait', seconds: 3 }, say('好了')));
  await canvas('from', '本来就关着', chain(start({ words: ['关'] }), { kind: 'notify', to: boss, text: 'x' }), false);
  const { body } = await copy(['cases']);
  expect(body.copied).toEqual({ cases: 5 });
  expect(Object.fromEntries(body.notes.map((n) => [n.name, n.why]))).toEqual({ 叫我来: 'people', 只对老板: 'people', 通知: 'people', 等一下: 'unfit' });
  const flows = await store.listBotCanvases('to');
  expect(Object.fromEntries(flows.map((c) => [c.name, c.enabled]))).toEqual({ 叫我来: true, 只对老板: false, 通知: false, 等一下: false, 本来就关着: false });
  expect(JSON.stringify(flows)).not.toContain('boss-id');
  // 来源没有变
  expect(JSON.stringify(await store.listBotCanvases('from'))).toContain('boss-id');
});

it('资料两边一起用，那边改了这边就变；别人的用不了，换了主人就不再用', async () => {
  await knowledge.saveDocument('from', { name: '价目', content: '29 元' });
  await knowledge.saveDocument('to', { name: '自己的', content: '自取' });
  await knowledge.saveDocument('theirs', { name: '别人的', content: '机密' });
  expect((await copy(['documents'])).body.copied).toEqual({ documents: 1 });
  const read = async () => (await knowledge.readDocuments('to')).map((d) => d.content);
  expect(await read()).toEqual(['自取', '29 元']);
  const [{ id }] = await knowledge.listDocuments('from');
  await knowledge.saveDocument('from', { name: '价目', content: '39 元' }, (await knowledge.getDocument('from', id))!);
  expect(await read()).toEqual(['自取', '39 元']);

  // 在设置里保存别的，不会把一起用的弄丢
  const form = await import('@/app/api/bots/[bot_id]/settings/route');
  expect((await call(form.PUT, 'to', 'PUT', { welcome: '你好' })).status).toBe(200);
  expect(await read()).toHaveLength(2);

  const { PUT } = await import('@/app/api/bots/[bot_id]/documents/shared/route');
  expect((await call(PUT, 'to', 'PUT', { from: 'theirs', on: true })).status).toBe(404);
  await settings.updateBotSettings('to', (old) => ({ ...old, sharedDocs: ['theirs', 'from'] }));
  expect(await read()).toEqual(['自取', '39 元']);
  await db.execute("UPDATE bots SET owner_id = 'stranger' WHERE id = 'from'");
  expect(await read()).toEqual(['自取']);
  await db.execute("UPDATE bots SET owner_id = 'owner' WHERE id = 'from'");
  expect((await call(PUT, 'to', 'PUT', { from: 'from', on: false })).status).toBe(200);
  expect(await read()).toEqual(['自取']);
});

it('话术和其他设置：不重复，来源没写的不清掉，保留天数和通知谁不动', async () => {
  const { addPhrases, listPhrases } = await import('@/lib/customers/phrases');
  await addPhrases('from', [{ group: '', title: 'a', content: '一' }, { group: '', title: 'b', content: '二' }]);
  await addPhrases('to', [{ group: '', title: 'c', content: '二' }]);
  await settings.updateBotSettings('from', (old) => ({ ...old, aiDailyLimit: 7, keepDays: 30, groupMentionOnly: true, notifyTo: { type: 'private', id: '42', name: 'x' } }));
  await settings.updateBotSettings('to', (old) => ({ ...old, welcome: '写好的' }));
  expect((await copy(['phrases', 'settings'])).body).toEqual({ copied: { phrases: 1, settings: 1 }, same: 1, notes: [], limit: null });
  expect((await listPhrases('to')).map((p) => p.content).toSorted()).toEqual(['一', '二']);
  expect(await settings.getBotSettings('to')).toMatchObject({ aiDailyLimit: 7, welcome: '写好的', keepDays: 0, groupMentionOnly: false, notifyTo: null });
});

it('数量到上限时说明，已经带过来的留着，不留半成品', async () => {
  for (const w of ['一', '二', '三']) await reply('from', { words: [w], reply: { kind: 'text', texts: [w] } });
  const platform = await import('@/lib/platform-settings');
  const spy = vi.spyOn(platform, 'getPlatformSettings').mockResolvedValue({ ...(await platform.getPlatformSettings()), maxFlowsPerUser: 4 } as never);
  const { body } = await copy(['cases']);
  spy.mockRestore();
  expect(body.copied).toEqual({ cases: 1 });
  expect(body.limit).toContain('4');
  expect(await data.countOwned('flows', 'owner')).toBe(4);
  expect(await data.countOwned('triggers', 'owner')).toBe(4);
  expect(await data.countOwned('jobs', 'owner')).toBe(4);
});

it('别人的机器人、自己复制给自己都不行', async () => {
  expect((await copy(['usual'], 'to', 'theirs')).status).toBe(404);
  expect((await copy(['usual'], 'to', 'to')).status).toBe(404);
  expect((await copy(['usual'], 'theirs', 'from')).status).toBeGreaterThanOrEqual(403);
});

it('没有内容可以带过来时，这边原来的回答留着', async () => {
  const images = await import('@/lib/bots/reply-images');
  const image = (await images.saveReplyImage(await botOf('from'), new Uint8Array([0xff, 0xd8, 0xff, 1])))!;
  await reply('from', { reply: { kind: 'text', texts: [''], extras: { image } } });
  await reply('to', { reply: { kind: 'text', texts: ['旧的'] } });
  await settings.updateBotSettings('from', (old) => ({ ...old, welcomeExtras: { image } }));
  await settings.updateBotSettings('to', (old) => ({ ...old, welcome: '写好的' }));
  const spy = vi.spyOn(images, 'readReplyImage').mockRejectedValue(new Error('down'));
  const { body } = await copy(['usual', 'settings']);
  spy.mockRestore();
  expect(body.copied).toEqual({ settings: 1 });
  expect(body.notes.map((n) => n.why)).toEqual(['image', 'failed', 'image']);
  expect(await repliesOf('to')).toMatchObject([{ kind: 'text', texts: ['旧的'], enabled: true }]);
  expect((await settings.getBotSettings('to')).welcome).toBe('写好的');
});

it('会换掉这边设过的时区、欢迎语时先说；没动过的不说', async () => {
  const { GET } = await import('@/app/api/bots/[bot_id]/copy/route');
  const replaces = async () => (await call(GET, 'to', 'GET', undefined, '?from=from')).body.replaces.settings;
  await settings.updateBotSettings('from', (old) => ({ ...old, welcome: '你好', aiDailyLimit: 5 }));
  expect(await replaces()).toBe(false);
  await settings.updateBotSettings('to', (old) => ({ ...old, timezone: 'America/New_York' }));
  expect(await replaces()).toBe(true);
  await settings.updateBotSettings('to', (old) => ({ ...old, timezone: 'Asia/Shanghai', welcome: '这边的' }));
  expect(await replaces()).toBe(true);
});

it('关着的流程去掉“只对这些人”也要说；同名但不一样的不当成已经有', async () => {
  const boss = { type: 'private' as const, id: 'boss-id', name: '老板' };
  await canvas('from', '只对老板', chain(start({ words: [], people: [boss] }), say('老板好')), false);
  await canvas('from', '退款', chain(start(), say('稍等')));
  await canvas('to', '退款', chain(start(), say('不退')));
  const { body } = await copy(['cases']);
  expect(body).toMatchObject({ copied: { cases: 1 }, same: 0 });
  expect(Object.fromEntries(body.notes.map((n) => [n.name, n.why]))).toEqual({ 只对老板: 'people', 退款: 'named' });
  // 带过来的再复制一次算一样的
  expect((await copy(['cases'])).body.same).toBe(1);
});

it('群管理只带共用的规则：不打开，不带频道和单独改过的群，这边设过的要说会换掉', async () => {
  const { db } = await import('@/lib/data-layer');
  await db.execute('DELETE FROM community_settings');
  await data.deleteBot('to');
  await data.saveBot({ id: 'to', platform: 'discord', name: 'to', enabled: true, config: {}, ownerId: 'owner', createdAt: 1, updatedAt: 1 });
  const { getGroupSettings, saveGroupSettings } = await import('@/lib/groups/settings');
  const { GET } = await import('@/app/api/bots/[bot_id]/copy/route');
  const preview = async () => (await call(GET, 'to', 'GET', undefined, '?from=from')).body;
  expect(await preview()).toMatchObject({ counts: { groups: 0 }, replaces: { groups: false } });
  await saveGroupSettings('from', '', 'welcome', { enabled: true, text: '你好', answers: ['小红书'] });
  await saveGroupSettings('from', '-100', 'welcome', { text: '只在这个群' });
  expect(await preview()).toMatchObject({ counts: { groups: 1 }, replaces: { groups: false } });
  expect((await copy(['groups'])).body).toMatchObject({ copied: { groups: 1 }, notes: [] });
  expect((await getGroupSettings('to')).welcome).toMatchObject({ enabled: false, text: '你好', answers: ['小红书'] });
  expect(await db.query("SELECT community_id FROM community_settings WHERE bot_id = 'to'")).toEqual([{ community_id: '' }]);
  expect((await settings.getBotSettings('to')).uses).toEqual(['answer', 'groups']);
  expect((await copy(['groups'])).body).toMatchObject({ copied: {}, same: 1 });
  // 别人看得到的通知地址，主人在那边确认过，不算在这边也确认了
  await saveGroupSettings('from', '', 'summary', { time: '20:00', channels: ['1'], seenOk: 'group:-5' });
  await copy(['groups']);
  expect((await getGroupSettings('to')).summary).toMatchObject({ enabled: false, time: '20:00', channels: [], seenOk: '' });
  await saveGroupSettings('to', '', 'welcome', { text: '这边自己写的' });
  expect(await preview()).toMatchObject({ replaces: { groups: true } });
});

it('没有群的平台不显示群管理', async () => {
  const { saveGroupSettings } = await import('@/lib/groups/settings');
  await saveGroupSettings('from', '', 'welcome', { enabled: true, text: '你好' });
  const { GET } = await import('@/app/api/bots/[bot_id]/copy/route');
  expect((await call(GET, 'to', 'GET', undefined, '?from=from')).body).toMatchObject({ counts: { groups: 0 } });
});
