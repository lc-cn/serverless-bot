import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileSteps } from '@/lib/canvas/compile';
import { canLink, findProblems, GraphSchema, mergeOf, nextOf, outsOf, type CanvasLink, type Graph, type NodeData, type StartData } from '@/lib/canvas/graph';
import { SYSTEM_ROLES } from '@/types/auth';

/** 画布：连线怎么变成步骤，以及保存、试运行、收消息、定时发送 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-canvas-'));
const state = vi.hoisted(() => ({
  user: { id: 'alice', permissions: [] as string[] },
  chats: [] as { messages: { role: string; content: string }[] }[],
  calls: [] as { url: string; body: string }[],
  sent: [] as { target: object; text: string }[],
}));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/net/safe-fetch', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (url: string, init: { body: string }) => {
    if (url.includes('/chat/completions')) {
      state.chats.push(JSON.parse(init.body));
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'AI 的回答' } }] });
    }
    state.calls.push({ url, body: init.body });
    return url.endsWith('/broken') ? new Response('坏了', { status: 500 }) : new Response('已发货 "明天" ${到}');
  },
}));

let data: typeof import('@/lib/persistence/data');
let db: (typeof import('@/lib/data-layer'))['db'];
let model = '';

const to = { type: 'group' as const, id: '-100', name: '售后群' };
const start = (d: Partial<StartData> = {}): NodeData => ({
  kind: 'start', event: 'message', words: [], where: 'all', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 }, timezone: 'UTC',
  to: { type: 'private', id: '', name: '' }, ...d,
});
const reply = (...texts: string[]): NodeData => ({ kind: 'reply', texts });
const check = (...words: string[]): NodeData => ({ kind: 'check', words });
/** 节点按顺序叫 n0、n1……；连线写成 'n0 n1' 或 'n1 yes n2' */
const graph = (nodes: NodeData[], ...links: string[]): Graph => ({
  nodes: nodes.map((d, i) => ({ id: `n${i}`, x: 0, y: 0, data: d })),
  links: links.map((l) => {
    const p = l.split(' ');
    return { from: p[0], out: (p.length === 3 ? p[1] : 'out') as CanvasLink['out'], to: p.at(-1)! };
  }),
});

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('CRON_SECRET', 'cron');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [
      id, `${id}@test.local`, id, '2026-01-01', '2026-01-01',
    ]);
    for (const platform of ['telegram', 'wechat_mp']) {
      await data.saveBot({
        id: `${id}-${platform}`, platform, name: id, enabled: true, config: { accessToken: 't' }, ownerId: id, createdAt: 1, updatedAt: 1,
      });
    }
  }
  const { createModel } = await import('@/lib/bots/auto-reply');
  model = await createModel('alice', { vendorKind: 'openai', vendorName: 'x', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' }, []);
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(async (target, message) => {
    state.sent.push({ target, text: message.map((s) => (s.data as { text?: string }).text ?? '').join('') });
    return { success: true, messageId: String(state.sent.length) };
  });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  state.user = { id: 'alice', permissions: [...SYSTEM_ROLES.MEMBER.permissions, 'agents:manage'] };
  state.chats.length = state.calls.length = state.sent.length = 0;
});

const request = (body: unknown) => new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) });
const read = async (res: Response) => ({ status: res.status, body: await res.json() });
const on = (bot_id: string, canvas_id = '') => ({ params: Promise.resolve({ bot_id, canvas_id }) });
const create = async (input: object, bot = 'alice-telegram') =>
  read(await (await import('@/app/api/bots/[bot_id]/canvases/route')).POST(request({ name: '流程', enabled: true, ...input }), on(bot)));
const patch = async (id: string, input: object, bot = 'alice-telegram') =>
  read(await (await import('@/app/api/bots/[bot_id]/canvases/[canvas_id]/route')).PATCH(request(input), on(bot, id)));
const remove = async (id: string, bot = 'alice-telegram') =>
  read(await (await import('@/app/api/bots/[bot_id]/canvases/[canvas_id]/route')).DELETE(request({}), on(bot, id)));
const run = async (g: Graph, text = '你好', bot = 'alice-telegram') =>
  read(await (await import('@/app/api/bots/[bot_id]/canvases/try/route')).POST(request({ graph: g, text, name: '小李' }), on(bot)));
const say = async (text: string) => {
  const { runSandboxChatPipeline } = await import('@/lib/sandbox/run-chat-pipeline');
  return (await runSandboxChatPipeline({ userId: 'alice', text, botId: 'alice-telegram' })).outbound.map((o) => o.text);
};

describe('连线', () => {
  /** 和引擎一样执行：条件不满足时跳过后面几步 */
  const walkSteps = (g: Graph, answers: Record<string, boolean>) => {
    const steps = compileSteps(g, 'telegram');
    const seen: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      const id = steps[i].id.split(':')[0];
      if (id !== 'goto') seen.push(id);
      if (steps[i].type === 'conditional' && !(id !== 'goto' && answers[id])) i += Number(steps[i].config.skipNext);
    }
    return seen;
  };
  const walkGraph = (g: Graph, answers: Record<string, boolean>) => {
    const seen: string[] = [];
    const kind = (id: string) => g.nodes.find((n) => n.id === id)!.data.kind;
    for (let id = nextOf(g.links, 'n0', 'out'); id; id = nextOf(g.links, id, kind(id) === 'check' ? (answers[id] ? 'yes' : 'no') : 'out')) seen.push(id);
    // 走到没有下一步的分支，交给平时的回答
    if (seen.length > 0 && kind(seen.at(-1)!) === 'check') seen.push('pass');
    return seen;
  };

  it('随便怎么连，执行顺序都和图上一样', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 400; round++) {
      const count = 2 + Math.floor(random() * 9);
      const g = graph([start(), ...Array.from({ length: count }, () => (random() < 0.45 ? check('x') : reply('y')))]);
      for (const n of g.nodes) {
        for (const out of outsOf(n.data.kind)) {
          const target = `n${1 + Math.floor(random() * count)}`;
          if (random() < 0.85 && canLink(g.links, n.id, target)) g.links.push({ from: n.id, out, to: target });
        }
      }
      expect(GraphSchema.safeParse(g).success).toBe(true);
      const answers = Object.fromEntries(g.nodes.map((n) => [n.id, random() < 0.5]));
      expect(walkSteps(g, answers)).toEqual(walkGraph(g, answers));
    }
  });

  it('绕回来、连到开头、一个出口连两条都不接受', () => {
    const nodes = [start(), reply('a'), check('x'), reply('b')];
    const ok = (...links: string[]) => GraphSchema.safeParse(graph(nodes, ...links)).success;
    expect(ok('n0 n1', 'n1 n2', 'n2 yes n3')).toBe(true);
    expect(ok('n0 n1', 'n1 n2', 'n2 yes n1')).toBe(false);
    expect(ok('n1 n0')).toBe(false);
    expect(ok('n0 n1', 'n0 n2')).toBe(false);
    expect(ok('n1 yes n2')).toBe(false);
    expect(ok('n0 missing')).toBe(false);
  });

  it('只有两边都一定经过的地方才算汇合', () => {
    const nodes = [start(), check('x'), reply('a'), check('y'), reply('b'), reply('c')];
    const both = graph(nodes, 'n0 n1', 'n1 yes n2', 'n2 n4', 'n1 no n3', 'n3 yes n4', 'n3 no n4', 'n4 n5');
    expect(mergeOf(both.nodes, both.links, 'n1')).toBe('n4');
    const some = graph(nodes, 'n0 n1', 'n1 yes n2', 'n2 n4', 'n1 no n3', 'n3 yes n4', 'n3 no n5');
    expect(mergeOf(some.nodes, some.links, 'n1')).toBeUndefined();
  });

  it('说明还缺什么，平台做不到的不能开启', () => {
    const g = graph([start(), check(), reply(' '), { kind: 'notify', to, text: '' }, { kind: 'fetch', url: 'abc' }, reply('没连上')], 'n0 n1', 'n1 yes n2', 'n1 no n3', 'n3 n4');
    expect(findProblems(g, 'telegram')).toEqual([
      { id: 'n1', code: 'words' }, { id: 'n2', code: 'text' }, { id: 'n3', code: 'text' }, { id: 'n4', code: 'url' },
    ]);
    expect(findProblems(graph([start()]), 'telegram')).toEqual([{ id: 'n0', code: 'step' }]);
    expect(findProblems(graph([start({ event: 'join' }), reply('a')], 'n0 n1'), 'wechat_mp')).toEqual([{ id: 'n0', code: 'unsupported' }]);
    expect(findProblems(graph([start({ event: 'time' }), check('x')], 'n0 n1'), 'telegram')).toEqual([{ id: 'n0', code: 'to' }, { id: 'n1', code: 'unsupported' }]);
  });
});

describe('试一试', () => {
  it('客服：要人工就回复并通知，其他交给 AI', async () => {
    const g = graph(
      [start(), check('人工', '${退款}'), reply('好的 {名字}，已经叫了同事。'), { kind: 'notify', to, text: '{名字}：{原话}' }, { kind: 'ai', prompt: '你是客服', modelId: model }],
      'n0 n1', 'n1 yes n2', 'n2 n3', 'n1 no n4',
    );
    const words = '找人工 "快点" ${event.sender.userId}';
    expect((await run(g, words)).body).toEqual({
      matched: true, path: ['n1', 'n2', 'n3'],
      sent: [{ text: '好的 小李，已经叫了同事。', elsewhere: false }, { text: `小李：${words}`, elsewhere: true }], passed: false,
    });
    expect((await run(g, '${退款}')).body.path).toEqual(['n1', 'n2', 'n3']);
    expect((await run(g, '营业到几点')).body).toMatchObject({ path: ['n1', 'n4'], sent: [{ text: 'AI 的回答' }] });
    expect(state.chats[0].messages[0].content).toContain('你是客服');
    expect(state.chats[0].messages.at(-1)!.content).toContain('营业到几点');
    // 每次试都从头开始，不带上一次的对话
    await run(g, '还有呢');
    expect(state.chats[1].messages).toHaveLength(state.chats[0].messages.length);
  });

  it('把原话交给自己的网址，用返回的文字回复；出错时说明停在哪一步', async () => {
    const g = (url: string) => graph([start({ words: ['订单'] }), { kind: 'wait', seconds: 30 }, { kind: 'fetch', url }, reply('还有别的吗')], 'n0 n1', 'n1 n2', 'n2 n3');
    const text = '订单 "1024"\n{x} \\';
    expect((await run(g('https://shop.test/ok'), text)).body).toEqual({
      matched: true, path: ['n1', 'n2', 'n3'],
      sent: [{ text: '已发货 "明天" ${到}', elsewhere: false }, { text: '还有别的吗', elsewhere: false }], passed: false,
    });
    expect(JSON.parse(state.calls[0].body)).toEqual({ text, name: '小李', userId: 'web', groupId: '' });
    const broken = (await run(g('https://shop.test/broken'), '订单')).body;
    expect(broken).toMatchObject({ path: ['n1', 'n2'], sent: [] });
    expect(broken.error).toContain('500');
    expect((await run(g('https://shop.test/ok'), '你好')).body).toEqual({ matched: false, path: [], sent: [], passed: false });
  });

  it('没填好、不是自己的机器人、没有 AI 权限时不运行', async () => {
    expect((await run(graph([start(), reply('')], 'n0 n1'))).status).toBe(400);
    expect((await run(graph([start(), reply('a')], 'n0 n1'), '你好', 'bob-telegram')).status).toBe(403);
    const ai = graph([start(), { kind: 'ai', prompt: '', modelId: model }], 'n0 n1');
    state.user = { id: 'alice', permissions: ['flows:update', 'bots:update'] };
    expect((await run(ai)).status).toBe(403);
    state.user = { id: 'bob', permissions: [...SYSTEM_ROLES.MEMBER.permissions, 'agents:manage'] };
    expect((await run(ai, '你好', 'bob-telegram')).status).toBe(400);
  });
});

describe('保存和运行', () => {
  it('没填完能保存，填好才能开启；别人看不到也改不了', async () => {
    const draft = graph([start(), reply('')], 'n0 n1');
    expect((await create({ graph: draft })).status).toBe(400);
    const { status, body } = await create({ graph: draft, enabled: false });
    expect(status).toBe(200);
    const id = body.canvas.id;
    expect((await patch(id, { enabled: true })).status).toBe(400);
    expect((await patch(id, { enabled: true, graph: graph([start({ words: ['暗号'] }), reply('对上了')], 'n0 n1') })).status).toBe(200);
    expect(await say('说个暗号')).toEqual(['对上了']);

    state.user = { id: 'bob', permissions: state.user.permissions };
    expect((await patch(id, { enabled: false })).status).toBe(403);
    expect((await patch(id, { enabled: false }, 'bob-telegram')).status).toBe(404);
    expect((await remove(id, 'bob-telegram')).status).toBe(404);
    const { GET } = await import('@/app/api/bots/[bot_id]/canvases/route');
    expect((await GET(request({}), on('alice-telegram'))).status).toBe(403);
    state.user = { id: 'alice', permissions: state.user.permissions };
    expect((await patch(id, { enabled: false })).status).toBe(200);
    expect(await say('说个暗号')).toEqual([]);
    expect((await remove(id)).status).toBe(200);
  });

  it('关键词规则先于处理所有消息的画布，画布先于平时的回复；列表和运行记录认得它', async () => {
    const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
    const add = (body: object) => POST(request(body), on('alice-telegram'));
    await add({ reply: { kind: 'text', texts: ['平时'] } });
    await add({ words: ['地址'], reply: { kind: 'text', texts: ['规则'] } });
    expect(await say('随便')).toEqual(['平时']);
    const { body } = await create({ name: '接待', graph: graph([start(), reply('画布')], 'n0 n1') });
    expect(await say('随便')).toEqual(['画布']);
    expect(await say('地址')).toEqual(['规则']);

    const { listBotItems } = await import('@/lib/bots/bot-list');
    const wechat = (await data.getBot('alice-wechat_mp'))!;
    const { markWebhookSeen } = await import('@/lib/bots/webhook-seen');
    await markWebhookSeen(wechat.id);
    expect((await listBotItems([wechat], 'zh-CN'))[0].state).toBe('silent');
    const second = await create({ graph: graph([start(), reply('公众号')], 'n0 n1') }, wechat.id);
    expect((await listBotItems([wechat], 'zh-CN'))[0].state).toBe('on');
    await patch(second.body.canvas.id, { enabled: false }, wechat.id);
    expect((await listBotItems([wechat], 'zh-CN'))[0].state).toBe('stopped');
    await remove(second.body.canvas.id, wechat.id);
    // 只迎新或只按时发的机器人也算在工作
    const telegram = (await data.getBot('alice-telegram'))!;
    await markWebhookSeen(telegram.id);
    const welcome = await create({ graph: graph([start({ event: 'join' }), reply('欢迎')], 'n0 n1') });
    expect((await listBotItems([telegram], 'zh-CN'))[0]).toMatchObject({ state: 'on', does: { groups: [], auto: { on: 0, all: 0 } } });
    await remove(welcome.body.canvas.id);
    await remove(body.canvas.id);
    // 只开了群管理的也算
    const { saveGroupSettings } = await import('@/lib/groups/settings');
    const does = async () => (await listBotItems([telegram], 'zh-CN'))[0];
    expect(await does()).toMatchObject({ does: { groups: [] } });
    await saveGroupSettings(telegram.id, '', 'cleanup', { enabled: true });
    expect(await does()).toMatchObject({ state: 'on', ready: 'on', does: { groups: ['cleanup'], cleanupTrial: true } });
    await saveGroupSettings(telegram.id, '', 'cleanup', { enabled: false });
  });

  it('新人进群时欢迎，机器人自己进群不算', async () => {
    const { body } = await create({ graph: graph([start({ event: 'join' }), reply('欢迎 {名字}')], 'n0 n1') });
    const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
    const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
    const adapter = new TelegramAdapter();
    const bot = adapter.getOrCreateBot((await data.getBot('alice-telegram'))!);
    const event = await adapter.parseEvent('alice-telegram', {
      update_id: 5,
      message: { message_id: 1, date: 1, chat: { id: -7, type: 'supergroup', title: '群' }, from: { id: 1, first_name: 'A' }, new_chat_members: [{ id: 8, first_name: '小王', is_bot: false }] },
    }, {});
    await runWebhookFlowPipeline({ platform: 'telegram', botId: 'alice-telegram', event: event!, bot, traceId: 't' });
    expect(state.sent).toMatchObject([{ target: { type: 'group', groupId: '-7' }, text: '欢迎 小王' }]);
    await remove(body.canvas.id);
  });

  it('到点只发一次，发给选好的人；改时间后不补发', async () => {
    const at = (time: string) => graph([start({ event: 'time', at: { repeat: 'hourly', time, weekday: 1, day: 1 }, to }), reply('早上好')], 'n0 n1');
    // 几分钟前刚到点
    const minute = (ago: number) => `00:${String(new Date(Date.now() - ago * 60_000).getUTCMinutes()).padStart(2, '0')}`;
    const { body } = await create({ graph: at(minute(3)) });
    const { runDueCanvases } = await import('@/lib/canvas/run');
    expect((await runDueCanvases()).ran).toEqual([]);
    const { listBotItems } = await import('@/lib/bots/bot-list');
    expect((await listBotItems([(await data.getBot('alice-telegram'))!], 'zh-CN'))[0]).toMatchObject({ state: 'on', does: { auto: { on: 1, all: 1 } } });
    const yesterday = Date.now() - 25 * 3600_000;
    await db.execute('UPDATE bot_canvases SET last_run_at = ? WHERE id = ?', [yesterday, body.canvas.id]);
    const both = await Promise.all([runDueCanvases(), runDueCanvases()]);
    expect(both.flatMap((r) => r.ran)).toEqual([body.canvas.id]);
    expect(state.sent).toEqual([{ target: { type: 'group', groupId: '-100' }, text: '早上好' }]);
    await db.execute('UPDATE bot_canvases SET last_run_at = ? WHERE id = ?', [yesterday, body.canvas.id]);
    await patch(body.canvas.id, { graph: at(minute(2)) });
    expect((await runDueCanvases()).ran).toEqual([]);
    // 晚了半小时以上的不发，留着等主人补
    await patch(body.canvas.id, { graph: at(minute(40)) });
    await db.execute('UPDATE bot_canvases SET last_run_at = ? WHERE id = ?', [yesterday, body.canvas.id]);
    expect((await runDueCanvases()).ran).toEqual([]);
    expect(await db.query("SELECT source_id FROM outgoing WHERE source_kind = 'canvas' AND status = 'late'")).toEqual([{ source_id: body.canvas.id }]);
    await remove(body.canvas.id);
  });

  it('到点让 AI 写的内容不占用每个人每天的提问次数', async () => {
    const { saveBotSettings, getBotSettings } = await import('@/lib/bots/bot-settings');
    const old = await getBotSettings('alice-telegram');
    await saveBotSettings('alice-telegram', { ...old, aiDailyLimit: 1 });
    const at = { repeat: 'hourly' as const, time: `00:${String(new Date(Date.now() - 120_000).getUTCMinutes()).padStart(2, '0')}`, weekday: 1, day: 1 };
    const { body } = await create({ graph: graph([start({ event: 'time', to, at }), { kind: 'ai', prompt: '早安', modelId: model }], 'n0 n1') });
    const { runDueCanvases } = await import('@/lib/canvas/run');
    for (let i = 0; i < 2; i++) {
      await db.execute('UPDATE bot_canvases SET last_run_at = ? WHERE id = ?', [Date.now() - 25 * 3600_000, body.canvas.id]);
      expect(await runDueCanvases()).toMatchObject({ ran: [body.canvas.id], errors: [] });
    }
    await saveBotSettings('alice-telegram', old);
    await remove(body.canvas.id);
  });

  it('已经发过消息的画布出错后不重试，免得重复发送；还没发过的照常重试', async () => {
    const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
    const { isFailedFlowResult } = await import('@/core/flow/flow-run-policy');
    const { TelegramBot } = await import('@/adapters/telegram/bot');
    const bot = new TelegramBot((await data.getBot('alice-telegram'))!);
    const broken: NodeData = { kind: 'fetch', url: 'https://shop.test/broken' };
    const failed = async (g: Graph) => {
      const { body } = await create({ graph: g });
      const id = crypto.randomUUID();
      const event = {
        id, messageId: id, type: 'message' as const, subType: 'private' as const, platform: 'telegram', botId: bot.id, timestamp: Date.now(),
        sender: { userId: '7', nickname: '小明', role: 'normal' as const }, content: [{ type: 'text' as const, data: { text: '查单' } }], rawContent: '查单', raw: {},
      };
      const results = await runWebhookFlowPipeline({ platform: 'telegram', botId: bot.id, event, bot, traceId: id });
      await remove(body.canvas.id);
      const result = results.find((r) => r.flowId === body.canvas.id)!;
      expect(result.error).toBeTruthy();
      return isFailedFlowResult(result);
    };
    expect(await failed(graph([start({ words: ['查单'] }), reply('稍等'), broken], 'n0 n1', 'n1 n2'))).toBe(false);
    expect(await failed(graph([start({ words: ['查单'] }), broken], 'n0 n1'))).toBe(true);
  });

  it('和流程共用数量上限；没有执行数据库迁移时原来的回复照常', async () => {
    const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = await import('@/lib/platform-settings');
    const count = await data.countOwned('flows', 'alice');
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxFlowsPerUser: count + 1 });
    const one = await create({ graph: graph([start({ words: ['a'] }), reply('a')], 'n0 n1') });
    expect(one.status).toBe(200);
    expect((await create({ graph: graph([start(), reply('a')], 'n0 n1') })).status).toBe(403);
    expect(await data.countOwned('flows', 'alice')).toBe(count + 1);
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS });

    await db.execute('ALTER TABLE bot_canvases RENAME TO gone', []);
    expect(await say('随便')).toEqual(['平时']);
    expect(await data.countOwned('flows', 'alice')).toBe(count);
    await db.execute('ALTER TABLE gone RENAME TO bot_canvases', []);
  });
});

describe('叫我来回', () => {
  const receive = async (text: string, from = '77', chat: Record<string, unknown> = {}, extra: object = {}) => {
    const { runWebhookFlowPipeline, appendInboundChatUserMessage } = await import('@/lib/webhook/process-webhook-flows');
    const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
    const adapter = new TelegramAdapter();
    const bot = adapter.getOrCreateBot((await data.getBot('alice-telegram'))!);
    const message = { message_id: Math.floor(Math.random() * 1e9), date: Math.floor(Date.now() / 1000), text, from: { id: Number(from), first_name: '小明' }, chat: { id: Number(from), type: 'private', ...chat }, ...extra };
    const event = (await adapter.parseEvent('alice-telegram', { update_id: message.message_id, message }, {}))!;
    await appendInboundChatUserMessage(event);
    return runWebhookFlowPipeline({ platform: 'telegram', botId: 'alice-telegram', event, bot, traceId: event.id });
  };
  const marks = async () => Object.fromEntries([...(await (await import('@/lib/chat/waiting')).listWaiting('alice-telegram'))].map(([k, v]) => [k, v.reason]));
  const human: NodeData = { kind: 'human', to: { type: 'private', id: '500', name: '店主' } };
  const texts = () => state.sent.map((s) => s.text);

  it('依次问资料：记进客户资料，反问时先答再接着问，问完把结果发给店主', async () => {
    const { getProfile } = await import('@/lib/customers/profile');
    const profile = async (id: string) => (await getProfile('alice-telegram', id)).fields.map(({ key, value, source }) => [key, value, source]);
    const ask: NodeData = {
      kind: 'ask',
      items: [
        { key: 'callName', label: '称呼', question: '怎么称呼你？' },
        { key: 'phone', label: '电话', question: '电话是多少？' },
        { key: 'custom', label: '人数', question: '一共几位？' },
      ],
    };
    const notify: NodeData = { kind: 'notify', to: { type: 'private', id: '500', name: '店主' }, text: '{名字}：{原话}' };
    const g = (where: 'private' | 'all') => graph([start({ words: ['预约'], where }), ask, reply('都记下了'), notify], 'n0 n1', 'n1 n2', 'n2 n3');
    // 群里不能问
    expect(findProblems(g('all'), 'telegram')).toEqual([{ id: 'n1', code: 'private' }]);
    const { body } = await create({ graph: g('private') });
    const hours = await create({ graph: graph([start({ words: ['营业时间'] }), reply('10 点到 8 点')], 'n0 n1') });

    await receive('我要预约', '90');
    await receive('营业时间', '90');
    expect(texts()).toEqual(['怎么称呼你？', '10 点到 8 点', '怎么称呼你？']);
    // 连着发来两句也各算各的
    await Promise.all([receive('小林', '90'), new Promise((r) => setTimeout(r, 20)).then(() => receive('13800000000', '90'))]);
    expect(texts().slice(3)).toEqual(['电话是多少？', '一共几位？']);
    expect(await profile('90')).toEqual([['callName', '小林', 'bot'], ['phone', '13800000000', 'bot']]);
    state.sent.length = 0;
    await receive('4 位', '90');
    expect(texts()).toEqual(['都记下了', expect.stringContaining('小林：我要预约\n称呼：小林\n电话：13800000000\n人数：4 位')]);
    expect(state.sent[1].target).toEqual({ type: 'private', userId: '500' });
    expect((await profile('90')).at(-1)).toEqual(['custom:人数', '4 位', 'bot']);

    // 知道的不再问；中途取消就不问了
    state.sent.length = 0;
    await receive('再预约一次', '90');
    await receive('算了', '90');
    expect(texts()).toEqual(['一共几位？', expect.stringContaining('先不填了')]);
    await receive('3 位', '90');
    expect((await profile('90')).at(-1)).toEqual(['custom:人数', '4 位', 'bot']);
    await remove(body.canvas.id);
    await remove(hours.body.canvas.id);
  });

  it('问资料时：说到自己的词、反问、主人插话、没连的分支', async () => {
    const items = [{ key: 'custom' as const, label: '人数', question: '一共几位？' }, { key: 'custom' as const, label: '日期', question: '哪天来？' }];
    const { body } = await create({ graph: graph([start({ words: ['订座'], where: 'private' }), { kind: 'ask', items }, check('十位'), reply('大桌')], 'n0 n1', 'n1 n2', 'n2 yes n3') });
    await receive('订座', '91');
    await receive('订座要多少钱？', '91');
    // 平时的回答答了，再接着问；不从头开始
    expect(texts()).toEqual(['一共几位？', '平时', '一共几位？']);
    await receive('4位', '91');
    await receive('订座', '91');
    expect(texts().slice(3)).toEqual(['哪天来？', '哪天来？']);
    state.sent.length = 0;
    await receive('周六', '91');
    // 没连的分支按平时的方式回答
    expect(texts()).toEqual(['平时']);

    // 主人回复过就不再等
    const { PAUSE_AFTER_MANUAL_REPLY_MS, pauseChat, resumeChat } = await import('@/lib/bots/bot-settings');
    const { getProfile } = await import('@/lib/customers/profile');
    await receive('订座', '92');
    await pauseChat('alice-telegram', { peerType: 'contact', peerId: '92' }, Date.now() + PAUSE_AFTER_MANUAL_REPLY_MS);
    await resumeChat('alice-telegram', { peerType: 'contact', peerId: '92' });
    await receive('太好了谢谢老板', '92');
    expect((await getProfile('alice-telegram', '92')).fields).toEqual([]);
    await remove(body.canvas.id);
  });

  it('试运行也能一句一句答', async () => {
    const g = graph([start({ words: ['报名'], where: 'private' }), { kind: 'ask', items: [{ key: 'phone', label: '电话', question: '电话？' }] }, reply('好了')], 'n0 n1', 'n1 n2');
    const { POST } = await import('@/app/api/bots/[bot_id]/canvases/try/route');
    const turn = async (text: string, waiting?: unknown) => (await read(await POST(request({ graph: g, text, waiting }), on('alice-telegram')))).body;
    const first = await turn('我要报名');
    expect(first).toMatchObject({ sent: [{ text: '电话？' }], waiting: { node: 'n1' } });
    const second = await turn('13800000000', first.waiting);
    expect(second).toMatchObject({ sent: [{ text: '好了' }], path: ['n2'] });
    expect(second.waiting).toBeUndefined();
  });

  it('回一句、停下、标记、把原话发给店主；看过或交还后去掉标记', async () => {
    const { body } = await create({ graph: graph([start({ words: ['人工'] }), reply('马上来'), human], 'n0 n1', 'n1 n2') });
    await receive('我要人工');
    expect(texts()).toEqual(['马上来', expect.stringContaining('我要人工')]);
    expect((await marks())['contact:77']).toBe('human');
    // 停下以后说的话不回，也不把原因改成没那么要紧的
    await receive('在吗，人工');
    // 不回对方，只把这句也转给店主
    expect(state.sent).toHaveLength(3);
    expect(state.sent[2]).toEqual({ target: { type: 'private', userId: '500' }, text: '🔔 小明: 在吗，人工' });
    expect((await marks())['contact:77']).toBe('human');

    const { listThreads } = await import('@/lib/chat/threads');
    const thread = async () => (await listThreads({ id: 'alice-telegram', platform: 'telegram' })).find((x) => x.id === '77')!;
    expect(await thread()).toMatchObject({ waiting: 'human', pausedUntil: expect.any(Number) });
    const put = async (path: 'handled' | 'pause', extra: object = {}) => {
      const route = path === 'handled' ? await import('@/app/api/chat/handled/route') : await import('@/app/api/chat/pause/route');
      return (await route.PUT(request({ bot_id: 'alice-telegram', peer_id: '77', peer_type: 'contact', ...extra }))).status;
    };
    state.user = { ...state.user, id: 'bob' };
    expect(await put('handled')).toBe(403);
    state.user = { ...state.user, id: 'alice' };
    expect(await put('handled')).toBe(200);
    // 不用回了就接着由机器人回，也不再转给店主
    expect(await thread()).toMatchObject({ waiting: null, pausedUntil: null });
    state.sent.length = 0;
    await put('pause', { paused: true });
    await receive('再问一句');
    // 在“叫我来”里选了自己，别的事也会告诉他
    expect(texts()).toEqual([expect.stringMatching(/^🔔 小明 发来消息，机器人停着\n再问一句/)]);
    expect(await put('pause', { paused: false })).toBe(200);
    expect((await thread()).pausedUntil).toBeNull();
    await remove(body.canvas.id);
  });

  it('引用提醒回话就发给对方；没引用的、别人引用的不转', async () => {
    const { body } = await create({ graph: graph([start({ words: ['人工'] }), reply('马上来'), human], 'n0 n1', 'n1 n2') });
    state.sent.length = 0;
    await receive('我要人工', '81');
    expect(texts()[1]).toMatch(/^🔔 小明: 我要人工\n\n引用这条消息回复/);
    await receive('还在吗', '81');
    const quote = (id: string) => ({ reply_to_message: { message_id: Number(id), date: 1, chat: { id: 500, type: 'private' } } });
    state.sent.length = 0;
    await receive('马上处理', '500', undefined, quote('3'));
    expect(state.sent).toEqual([
      { target: { type: 'private', userId: '81' }, text: '马上处理' },
      expect.objectContaining({ text: expect.stringMatching(/^已发给小明。接下来 1 小时/) }),
    ]);
    expect((await marks())['contact:81']).toBeUndefined();
    // 图片转不过去，要告诉店主，不发半截
    state.sent.length = 0;
    await receive('', '500', undefined, { ...quote('3'), text: undefined, caption: '看这个', photo: [{ file_id: 'x', file_unique_id: 'x', width: 1, height: 1 }] });
    expect(texts()).toEqual([expect.stringContaining('只能转发文字')]);
    const { getChatStore } = await import('@/lib/persistence');
    const saved = await getChatStore().listMessages({ platform: 'telegram', botId: 'alice-telegram', peerId: '81', peerType: 'contact' });
    expect(saved).toContainEqual(expect.objectContaining({ role: 'bot', text: '马上处理' }));
    state.sent.length = 0;
    await receive('冒充', '82', undefined, quote('2'));
    await receive('我要人工', '83');
    state.sent.length = 0;
    await receive('没引用', '500');
    expect(texts()).toEqual([expect.stringMatching(/^这句还没有发出去。要发给谁？回数字：\n1\. 小明 · .+\n2\. 小明 · /)]);
    expect(state.sent.filter((s) => (s.target as { userId?: string }).userId === '81')).toEqual([]);
    await remove(body.canvas.id);
  });

  it('群里只标记不停下；试一试什么都不改', async () => {
    const g = graph([start({ words: ['人工'] }), reply('马上来'), human], 'n0 n1', 'n1 n2');
    const { body } = await create({ graph: g });
    const before = await marks();
    expect((await run(g, '人工')).body).toMatchObject({ path: ['n1', 'n2'], sent: [{ text: '马上来' }, { elsewhere: true }] });
    await say('人工');
    expect(await marks()).toEqual(before);
    state.sent.length = 0;
    for (let i = 0; i < 2; i++) await receive('人工', '78', { id: -9, type: 'supergroup', title: '群' });
    expect(texts().filter((x) => x === '马上来')).toHaveLength(2);
    expect(await marks()).toMatchObject({ 'group:-9': 'human' });
    const { getChatStore } = await import('@/lib/persistence');
    const saved = await getChatStore().listMessages({ platform: 'telegram', botId: 'alice-telegram', peerId: '-9', peerType: 'group' });
    expect(saved.filter((m) => m.role === 'user').map((m) => m.from)).toEqual(['小明', '小明']);
    await remove(body.canvas.id);
  });

  it('走到没有下一步的分支，按平时的方式回答；做过事的不算', async () => {
    const { takesAll } = await import('@/lib/canvas/graph');
    const g = graph([start(), check('报名'), reply('登记了')], 'n0 n1', 'n1 yes n2');
    expect(takesAll(g)).toBe(false);
    expect((await run(g, '你好')).body).toMatchObject({ matched: true, passed: true, sent: [] });
    expect((await run(g, '报名')).body).toMatchObject({ passed: false, sent: [{ text: '登记了' }] });
    const { body } = await create({ graph: g });
    const results = await receive('你好', '79');
    expect(texts()).toEqual(['平时']);
    expect(results.find((r) => r.flowId === body.canvas.id)?.matched).toBe(false);
    state.sent.length = 0;
    await receive('我要报名', '79');
    expect(texts()).toEqual(['登记了']);
    await remove(body.canvas.id);

    state.sent.length = 0;
    const after = await create({ graph: graph([start(), reply('先说一句'), check('报名')], 'n0 n1', 'n1 n2') });
    await receive('你好', '79');
    expect(texts()).toEqual(['先说一句']);
    await remove(after.body.canvas.id);
  });

  it('出错时标成出错，再答上来就去掉；暂停时说的话标成没人回；主人回复后去掉', async () => {
    const { saveBotSettings, getBotSettings } = await import('@/lib/bots/bot-settings');
    await saveBotSettings('alice-telegram', { ...(await getBotSettings('alice-telegram')), failureReply: '出错了，稍后再试' });
    // 已经发过话的不再重试，马上标成出错
    const broken = await create({ graph: graph([start({ words: ['查单'] }), reply('稍等'), { kind: 'fetch', url: 'https://shop.test/broken' }], 'n0 n1', 'n1 n2') });
    await receive('查单', '80');
    const { markWaiting, clearWaiting } = await import('@/lib/chat/waiting');
    const peer = { peerType: 'contact' as const, peerId: '80' };
    expect((await marks())['contact:80']).toBe('failed');
    // 说了“稍等”又没查到，还要告诉对方出错了
    expect(texts()).toEqual(['稍等', '出错了，稍后再试']);
    await receive('随便', '80');
    expect((await marks())['contact:80']).toBeUndefined();
    await remove(broken.body.canvas.id);

    const { pauseChat, resumeChat, PAUSE_FOREVER } = await import('@/lib/bots/bot-settings');
    await pauseChat('alice-telegram', peer, PAUSE_FOREVER);
    await receive('有人吗', '80');
    expect((await marks())['contact:80']).toBe('missed');
    await markWaiting('alice-telegram', peer, 'human');
    expect((await marks())['contact:80']).toBe('human');
    // 列表显示对方最后说的那句；超过七天的不再算在等
    const { listThreads } = await import('@/lib/chat/threads');
    const thread = async () => (await listThreads({ id: 'alice-telegram', platform: 'telegram' })).find((x) => x.id === '80');
    expect(await thread()).toMatchObject({ asked: '有人吗', waiting: 'human' });
    // 查得到以前说过的话，不只是最后一句；% 不当通配符
    const search = async (words: string) => (await listThreads({ id: 'alice-telegram', platform: 'telegram' }, words)).map((x) => [x.id, x.found]);
    expect(await search('查单')).toContainEqual(['80', '查单']);
    expect(await search('%')).toEqual([]);
    // 交还时对方最后一句还没人回，留在“等你回复”里
    const { PUT } = await import('@/app/api/chat/pause/route');
    const handBack = await PUT(request({ bot_id: 'alice-telegram', peer_id: '80', peer_type: 'contact', paused: false }));
    expect(await handBack.json()).toMatchObject({ unanswered: true });
    expect((await marks())['contact:80']).toBe('missed');
    await db.execute("UPDATE messages SET created_at = ? WHERE bot_id = 'alice-telegram' AND peer_id = '80'", [new Date(Date.now() - 8 * 86400_000).toISOString()]);
    expect(await thread()).toMatchObject({ waiting: null });
    await clearWaiting('alice-telegram', peer);
    expect((await marks())['contact:80']).toBeUndefined();
    await resumeChat('alice-telegram', peer);
  });
});

describe('先后顺序', () => {
  it('按主人排的先用哪条，换回复方式后还在原来的位置', async () => {
    const bot = 'alice-telegram';
    const replies = await import('@/app/api/bots/[bot_id]/replies/route');
    const order = async (ids: string[]) => (await (await import('@/app/api/bots/[bot_id]/order/route')).PUT(request({ ids }), on(bot))).status;
    const rule = async (text: string, replaces?: string) =>
      (await read(await replies.POST(request({ words: ['排队'], where: 'all', replaces, reply: { kind: 'text', texts: [text] } }), on(bot)))).body.flow.id as string;
    const flow = (await create({ graph: graph([start({ words: ['排队'] }), reply('流程的')], 'n0 n1') })).body.canvas.id as string;
    const first = await rule('规则的');
    expect(await say('要排队吗')).toEqual(['流程的']);
    expect(await order([first, flow])).toBe(200);
    expect(await say('要排队吗')).toEqual(['规则的']);

    const second = await rule('新规则的', first);
    expect((await read(await replies.GET(request({}), on(bot)))).body.order).toEqual([second, flow]);
    expect(await say('要排队吗')).toEqual(['新规则的']);

    // 前面的测试留下的“平时的回答”先停用
    for (const f of await data.listFlowsForUser('alice', 'message')) {
      if (f.id !== second) await data.updateFlow({ ...f, enabled: false });
    }
    // 改成平时的回答，就不再占着前面的位置
    const { PATCH } = await import('@/app/api/bots/[bot_id]/replies/[flow_id]/route');
    const edit = async (input: object) =>
      (await PATCH(request(input), { params: Promise.resolve({ bot_id: bot, flow_id: second }) })).status;
    expect(await edit({ words: [], where: 'all' })).toBe(200);
    expect(await say('要排队吗')).toEqual(['流程的']);
    expect(await edit({ words: ['排队'] })).toBe(200);
    expect(await order([second, flow])).toBe(200);

    // 别人排不了
    state.user = { ...state.user, id: 'bob' };
    expect(await order([flow, second])).not.toBe(200);
    state.user = { ...state.user, id: 'alice' };
    expect(await say('要排队吗')).toEqual(['新规则的']);
    await remove(flow);
  });
});
