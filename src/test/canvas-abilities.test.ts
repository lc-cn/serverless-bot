import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileSteps } from '@/lib/canvas/compile';
import { checksFor, eventsFor, findProblems, kindsFor, strangeTags, type CanvasLink, type CheckData, type Graph, type NodeData, type StartData } from '@/lib/canvas/graph';
import { SYSTEM_ROLES } from '@/types/auth';

/** 画布里的各种开头、判断和步骤 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-abilities-'));
const state = vi.hoisted(() => ({
  user: { id: 'alice', permissions: [] as string[] },
  chats: [] as { messages: { role: string; content: string }[] }[],
  calls: [] as { url: string; method?: string; headers?: Record<string, string>; body?: string }[],
  down: false,
  sent: [] as { target: object; text: string }[],
}));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/net/safe-fetch', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (url: string, init: { method?: string; headers?: Record<string, string>; body: string }) => {
    if (url.includes('/chat/completions')) {
      state.chats.push(JSON.parse(init.body));
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'AI 的回答' } }] });
    }
    state.calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (state.down) return new Response('坏了', { status: 500 });
    return Response.json({ data: { status: '已发货', count: '1,024' } });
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
const check = (by: CheckData['by'], d: Partial<CheckData> = {}): NodeData => ({ kind: 'check', words: [], by, ...d });
/** 分两路，各回一个字 */
const fork = (first: NodeData, by: NodeData) => graph([first, by, reply('是'), reply('否')], 'n0 n1', 'n1 yes n2', 'n1 no n3');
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
    for (const platform of ['telegram', 'qq']) {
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
const remove = (id: string) => db.execute('DELETE FROM bot_canvases WHERE id = ?', [id]);
const run = async (g: Graph, text = '你好', bot = 'alice-telegram') =>
  read(await (await import('@/app/api/bots/[bot_id]/canvases/try/route')).POST(request({ graph: g, text, name: '小李', group: '客户群' }), on(bot)));

const texts = async (g: Graph, text?: string, bot?: string) => {
  const { status, body } = await run(g, text, bot);
  expect({ status, error: body.error }).toEqual({ status: 200, error: undefined });
  return body.sent.map((x: { text: string }) => x.text) as string[];
};
/** Telegram 发来的一件事，照真的走一遍 */
const receive = async (update: object) => {
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const adapter = new TelegramAdapter();
  const bot = adapter.getOrCreateBot((await data.getBot('alice-telegram'))!);
  const event = await adapter.parseEvent('alice-telegram', { update_id: Math.floor(Math.random() * 1e9), ...update }, {});
  await runWebhookFlowPipeline({ platform: 'telegram', botId: 'alice-telegram', event: event!, bot, traceId: 't' });
};
const li = { id: 7, first_name: '小李', is_bot: false };
const group = { id: -9, type: 'supergroup', title: '客户群' };
const message = (text: string, more: object = {}) => ({ message: { message_id: 3, date: 1, chat: { id: 7, type: 'private' }, from: li, text, ...more } });

describe('平台做得到什么', () => {
  it('每个平台只列它收得到、做得到的', () => {
    expect(eventsFor('telegram')).toEqual(['message', 'follow', 'join', 'time', 'request', 'leave', 'added', 'unfollow']);
    expect(eventsFor('wechat_mp')).toEqual(['message', 'follow', 'menu', 'unfollow']);
    expect(eventsFor('discord')).toEqual(['message', 'follow', 'join', 'time', 'leave', 'added', 'unfollow']);
    expect(checksFor('wechat_mp', 'message')).not.toContain('place');
    expect(checksFor('telegram', 'time')).toEqual(['hours', 'value']);
    expect(kindsFor('telegram', 'request')).toContain('approve');
    expect(kindsFor('telegram', 'message')).not.toContain('approve');
    expect(kindsFor('telegram', 'unfollow')).not.toContain('reply');
    expect(kindsFor('wechat_mp', 'message')).not.toContain('recall');
  });

  it('没填好的指出来', () => {
    const code = (first: NodeData, d: NodeData, platform = 'telegram') => findProblems(graph([first, d], 'n0 n1'), platform).map((p) => p.code);
    expect(code(start(), check('media'))).toEqual(['media']);
    expect(code(start(), check('hours', { hours: { from: '09:00', to: '18:00', days: [] } }))).toEqual(['days']);
    expect(code(start(), check('people'))).toEqual(['people']);
    expect(code(start(), check('tag'))).toEqual(['tag']);
    expect(code(start(), check('value', { value: { name: '没有', op: 'filled', to: '' } }))).toEqual(['value']);
    expect(code(start(), check('words', { words: ['('], match: 'regex' }))).toEqual(['pattern']);
    expect(code(start(), { kind: 'pick', what: 'number', pattern: '', name: ' ' })).toEqual(['name']);
    expect(code(start(), { kind: 'recall' })).toEqual(['group']);
    expect(code(start({ where: 'group' }), { kind: 'recall' })).toEqual([]);
    expect(code(start({ event: 'unfollow' }), { kind: 'ai', prompt: 'x', modelId: 'm' })).toEqual(['name']);
    expect(code(start({ event: 'request' }), { kind: 'approve', accept: true, reason: '' }, 'qq')).toEqual([]);
  });
});

describe('判断', () => {
  it('怎么算说到：整句、开头、自己写的规则', async () => {
    const words = (match: CheckData['match'], word: string) => fork(start(), check('words', { words: [word], match }));
    expect(await texts(words('exact', '退款'), '退款')).toEqual(['是']);
    expect(await texts(words('exact', '退款'), '我要退款')).toEqual(['否']);
    expect(await texts(words('prefix', 'VIP'), 'vip 来了')).toEqual(['是']);
    expect(await texts(words('prefix', 'VIP'), '我是 vip')).toEqual(['否']);
    expect(await texts(words('regex', '订单\\s*\\d{3,}'), '查订单 1234')).toEqual(['是']);
    expect(await texts(words('regex', '订单\\s*\\d{3,}'), '查订单 1')).toEqual(['否']);
    // 开头也一样
    expect((await run(graph([start({ words: ['你好'], match: 'exact' }), reply('a')], 'n0 n1'), '你好吗')).body.matched).toBe(false);
    // 引擎不支持的写法说清楚，不会运行
    expect((await run(words('regex', '(?=a)b'), 'b')).status).toBe(400);
  });

  it('几点：跨过半夜也对，星期按选的时区算', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T02:30:00Z') });
    try {
      const hours = (from: string, to: string, days: number[], timezone: string) => fork(start({ timezone }), check('hours', { hours: { from, to, days } }));
      expect(await texts(hours('09:00', '18:00', [5], 'Asia/Shanghai'))).toEqual(['是']);
      expect(await texts(hours('09:00', '18:00', [5], 'UTC'))).toEqual(['否']);
      expect(await texts(hours('09:00', '18:00', [1, 2], 'Asia/Shanghai'))).toEqual(['否']);
      expect(await texts(hours('22:00', '06:00', [5], 'UTC'))).toEqual(['否']);
      expect(await texts(hours('22:00', '06:00', [4], 'UTC'))).toEqual(['是']);
      expect(await texts(hours('22:00', '06:00', [4], 'America/New_York'))).toEqual(['否']);
      // 现在是 UTC 周五 02:30，算周四夜里的
      expect(await texts(graph([start({ timezone: 'Asia/Shanghai' }), reply('{日期} {时间} {群名}')], 'n0 n1'))).toEqual(['2026/12/25 10:30 ']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('试一试能假装时间、身份和标签', async () => {
    const { POST } = await import('@/app/api/bots/[bot_id]/canvases/try/route');
    for (const by of ['tag', 'role', 'hours'] as const) {
      const g = fork(start(), check(by, { tag: 'x', hours: { from: '09:00', to: '18:00', days: [1] } }));
      for (const yes of [true, false]) {
        const { body } = await read(await POST(request({ graph: g, text: '你好', name: '小李', pretend: { n1: yes } }), on('alice-telegram')));
        expect(body.sent.map((x: { text: string }) => x.text)).toEqual([yes ? '是' : '否']);
      }
    }
  });

  it('在哪里、是谁、是不是管理员', async () => {
    expect(await texts(fork(start(), check('place')))).toEqual(['否']);
    expect(await texts(fork(start({ where: 'group' }), check('place')))).toEqual(['是']);
    expect(await texts(fork(start(), check('media', { media: ['image'] })))).toEqual(['否']);
    expect(await texts(fork(start(), check('people', { people: [{ type: 'private', id: 'web', name: '' }] })))).toEqual(['是']);
    expect(await texts(fork(start({ where: 'group' }), check('people', { people: [to] })))).toEqual(['否']);
    expect(await texts(fork(start({ where: 'group' }), check('role')), '你好', 'alice-qq')).toEqual(['否']);
  });
});

describe('步骤', () => {
  it('取出一段，后面写进回复、拿来比较；没有就是空的', async () => {
    const pick = (what: 'number' | 'phone' | 'email' | 'link' | 'after' | 'regex', pattern = '') =>
      graph([start(), { kind: 'pick', what, pattern, name: '编号' }, reply('[{编号}]')], 'n0 n1', 'n1 n2');
    expect(await texts(pick('number'), '订单 8899 到哪了')).toEqual(['[8899]']);
    expect(await texts(pick('number'), '没有')).toEqual(['[]']);
    expect(await texts(pick('phone'), '电话 138 0013 8000，谢谢')).toEqual(['[138 0013 8000]']);
    expect(await texts(pick('email'), '发到 a.b@test.com 吧')).toEqual(['[a.b@test.com]']);
    expect(await texts(pick('link'), '看 https://a.test/x?y=1，好吗')).toEqual(['[https://a.test/x?y=1]']);
    expect(await texts(pick('after', '订单号'), '订单号是 A12，谢谢')).toEqual(['[A12]']);
    expect(await texts(pick('regex', '[a-z](\\d+)'), '款式 B77')).toEqual(['[77]']);
    // 客人写的 ${} 只当文字
    expect(await texts(pick('after', '叫'), '叫${1+1}')).toEqual(['[${1+1}]']);

    const compare = (op: 'more' | 'less' | 'is' | 'filled', value = '') =>
      graph([start(), { kind: 'pick', what: 'number', pattern: '', name: '数量' }, check('value', { value: { name: '数量', op, to: value } }), reply('是'), reply('否')], 'n0 n1', 'n1 n2', 'n2 yes n3', 'n2 no n4');
    expect(await texts(compare('more', '100'), '要 120 个')).toEqual(['是']);
    expect(await texts(compare('more', '100'), '要 99 个')).toEqual(['否']);
    expect(await texts(compare('more', '1,000'), '要 50 个')).toEqual(['否']);
    expect(await texts(compare('more', '100'), '要 1,024 个')).toEqual(['是']);
    expect(findProblems(compare('more', '很多'), 'telegram').map((p) => p.code)).toEqual(['number']);
    expect(await texts(compare('less', '100'), '不要')).toEqual(['否']);
    expect(await texts(compare('is', '5'), '5')).toEqual(['是']);
    expect(await texts(compare('filled'), '随便')).toEqual(['否']);
  });

  it('自己设置怎么访问：网址和 JSON 里的内容会转义，只取其中一项，记下来后面用', async () => {
    const g = graph(
      [
        start(),
        { kind: 'fetch', url: 'https://shop.test/o?q={原话}', save: '状态', custom: { method: 'POST', headers: [{ name: 'X-Key', value: 'k' }], body: '{"said": "{原话}"}', path: 'data.status' } },
        check('value', { value: { name: '状态', op: 'has', to: '发货' } }),
        reply('状态：{状态}'),
        reply('没有'),
      ],
      'n0 n1', 'n1 n2', 'n2 yes n3', 'n2 no n4',
    );
    expect(await texts(g, 'a"&b')).toEqual(['状态：已发货']);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({ url: 'https://shop.test/o?q=a%22%26b', method: 'POST', headers: { 'X-Key': 'k' } });
    expect(JSON.parse(state.calls[0].body!)).toEqual({ said: 'a"&b' });
  });

  it('一次返回里取几项；访问失败时可以接着走；写错的当场指出来', async () => {
    const fetch = (custom: object, more: object = {}): NodeData => ({ kind: 'fetch', url: 'https://shop.test/a', save: '状态', custom: { method: 'GET', headers: [], body: '', path: 'data.status', ...custom }, ...more });
    const g = (d: NodeData) => graph([start(), d, reply('{状态}|{数量}|{没有}')], 'n0 n1', 'n1 n2');
    expect(await texts(g(fetch({ more: [{ path: 'data.count', name: '数量' }, { path: 'data.x.y', name: '没有' }] })))).toEqual(['已发货|1,024|']);
    // 不写取哪一项时整个留着，对象写成文字
    expect(await texts(g(fetch({ path: '', more: [{ path: 'data', name: '数量' }] })))).toEqual(['{"data":{"status":"已发货","count":"1,024"}}|{"status":"已发货","count":"1,024"}|{没有}']);
    state.down = true;
    expect(await texts(g(fetch({ more: [{ path: 'data.count', name: '数量' }, { path: 'x', name: '没有' }] }, { goesOn: true })))).toEqual(['||']);
    expect((await run(g(fetch({ more: [{ path: 'data.count', name: '数量' }] })))).body).toMatchObject({ sent: [], error: expect.stringContaining('500') });
    state.down = false;

    const code = (custom: object) => findProblems(g(fetch(custom)), 'telegram').map((p) => p.code);
    expect(code({ method: 'POST', body: '{"a": "{原话}", "n": {状态}, "o": {"b": 1}}' })).toEqual([]);
    expect(code({ method: 'POST', body: '{"a": "{原话}"' })).toEqual(['json']);
    expect(code({ more: [{ path: 'a', name: '' }] })).toEqual(['name']);
    expect(findProblems(graph([start({ words: ['a(?!b)'], match: 'regex' }), reply('a')], 'n0 n1'), 'telegram')).toEqual([{ id: 'n0', code: 'pattern' }]);
    expect(strangeTags(reply('{名字} {状态} {写错了}'), ['状态'])).toEqual(['写错了']);
  });

  it('网址不能被 .. 改掉目录；请求头能写中文；发过的请求不重发；{ 日期 } 带空格也认', async () => {
    const g = graph([start(), { kind: 'fetch', url: 'https://shop.test/u/{原话}/tag', custom: { method: 'DELETE', headers: [{ name: 'X-Name', value: '{名字}' }], body: '', path: 'data.status' } }, reply('{ 日期 }')], 'n0 n1', 'n1 n2');
    const sent = await texts(g, '..');
    expect(sent[1]).toMatch(/^\d{4}\//);
    expect(state.calls[0]).toMatchObject({ url: 'https://shop.test/u//tag', headers: { 'X-Name': encodeURI('小李') } });
    const { hasActed } = await import('@/core/flow/flow-run-policy');
    const { StepExecutor } = await import('@/core/flow/step-executor');
    const post = async (method: string) => {
      const [step] = compileSteps(graph([start(), { kind: 'fetch', url: 'https://shop.test/a', save: 'x', custom: { method: method as 'GET', headers: [], body: '', path: '' } }], 'n0 n1'), 'telegram');
      const result = await StepExecutor.execute(step, { event: {}, variables: {}, bot: {}, job: { id: 'j', name: 'j' }, stepResults: [] } as never);
      return hasActed({ jobs: [{ steps: [result] }] } as never);
    };
    state.down = true;
    expect(await post('POST')).toBe(true);
    expect(await post('GET')).toBe(false);
    state.down = false;
    expect(await post('GET')).toBe(true);
  });

  it('AI 写的先记下来，不直接发出去', async () => {
    const g = graph([start(), { kind: 'ai', prompt: '总结', modelId: model, save: '总结' }, reply('记：{总结}')], 'n0 n1', 'n1 n2');
    expect(await texts(g)).toEqual(['记：AI 的回答']);
  });

  it('问资料之前记下的，答完以后还在', async () => {
    const ask = { key: 'callName' as const, label: '称呼', question: '怎么称呼？' };
    const g = graph([start({ where: 'private' }), { kind: 'pick', what: 'number', pattern: '', name: '编号' }, { kind: 'ask', items: [ask] }, reply('{称呼}：{编号}')], 'n0 n1', 'n1 n2', 'n2 n3');
    const first = await run(g, '订单 55');
    expect(first.body.sent[0].text).toContain('怎么称呼？');
    const { POST } = await import('@/app/api/bots/[bot_id]/canvases/try/route');
    const next = await read(await POST(request({ graph: g, text: '王芳', name: '小李', waiting: first.body.waiting }), on('alice-telegram')));
    expect(next.body.sent.at(-1).text).toBe('王芳：55');
  });
});

it('禁言、移出群：调用平台，只在群里，做不到的平台不提供', async () => {
  const moderate = (remove: boolean): Graph => graph([start({ where: 'group', words: ['刷单'] }), { kind: 'moderate', remove, minutes: 60 }], 'n0 n1');
  expect(findProblems(moderate(true), 'qq')).toEqual([]);
  expect(findProblems(moderate(true), 'wechat_mp').at(-1)?.code).toBe('unsupported');
  expect((await run(moderate(true), '刷单', 'alice-qq')).body).toMatchObject({ path: ['n1'] });
  const { executeModerateMember } = await import('@/core/flow/step-handlers/request-recall');
  const bot = { muteMember: vi.fn(async () => true), removeMember: vi.fn(async () => false) };
  const step = (remove: boolean, groupId?: string) =>
    executeModerateMember({ type: 'moderate_member', config: { remove, minutes: 60 } } as never, { bot, event: { type: 'message', groupId, sender: { userId: 'u' } } } as never);
  await step(false, 'g');
  expect(bot.muteMember).toHaveBeenCalledWith('g', 'u', 3600);
  await expect(step(true, 'g')).rejects.toThrow('may not be an admin');
  await expect(step(true)).rejects.toThrow('group');
});

describe('各种开头', () => {
  it('试一试：每种开头都能走', async () => {
    const to7 = { type: 'private' as const, id: '7', name: '' };
    for (const event of ['follow', 'join', 'leave', 'added'] as const) expect(await texts(graph([start({ event }), reply('你好{名字}')], 'n0 n1'), '')).toEqual(['你好小李']);
    expect(await texts(graph([start({ event: 'unfollow' }), { kind: 'notify', to: to7, text: '{名字}走了' }], 'n0 n1'), '')).toEqual(['小李走了']);
    const g = graph([start({ event: 'request' }), check('words', { words: ['朋友'] }), { kind: 'approve', accept: true, reason: '' }, { kind: 'approve', accept: false, reason: '' }], 'n0 n1', 'n1 yes n2', 'n1 no n3');
    expect((await run(g, '朋友介绍')).body).toMatchObject({ path: ['n1', 'n2'] });
    expect((await run(g, '')).body).toMatchObject({ path: ['n1', 'n3'] });
    expect((await run(g, '')).body.error).toBeUndefined();
  });

  it('第一次来：打招呼、贴标签，后面能按标签分开', async () => {
    const hello = await create({ graph: graph([start({ event: 'follow' }), reply('欢迎'), { kind: 'tag', op: 'add', tag: '新客户' }], 'n0 n1', 'n1 n2') });
    expect(hello.status).toBeLessThan(300);
    const usual = await create({ graph: fork(start(), check('tag', { tag: '新客户' })) });
    const { updateBotSettings } = await import('@/lib/bots/bot-settings');
    await updateBotSettings('alice-telegram', (s) => ({ ...s, welcome: '旧的欢迎语' }));
    await receive(message('/start', { entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
    // 有了自己的流程，欢迎语不再另外发一遍
    expect(state.sent.map((x) => x.text)).toEqual(['欢迎']);
    await receive(message('在吗', { message_id: 4 }));
    expect(state.sent.at(-1)!.text).toBe('是');
    await updateBotSettings('alice-telegram', (s) => ({ ...s, welcome: '' }));
    await remove(hello.body.canvas.id);
    await remove(usual.body.canvas.id);
  });

  it('只对选中的群', async () => {
    const { body } = await create({ graph: graph([start({ event: 'join', people: [{ type: 'group', id: '-9', name: '' }] }), reply('欢迎{名字}来到{群名}')], 'n0 n1') });
    const join = (chat: object) => receive({ message: { message_id: 1, date: 1, chat, from: li, new_chat_members: [li] } });
    await join({ ...group, id: -10 });
    expect(state.sent).toEqual([]);
    await join(group);
    expect(state.sent).toMatchObject([{ target: { type: 'group', groupId: '-9' }, text: '欢迎小李来到客户群' }]);
    await remove(body.canvas.id);
  });

  it('进群申请和删广告：真的调用平台；平台不答应时算出错', async () => {
    const { TelegramBot } = await import('@/adapters/telegram/bot');
    const decide = vi.spyOn(TelegramBot.prototype, 'handleGroupRequest').mockResolvedValue(true);
    const recall = vi.spyOn(TelegramBot.prototype, 'recallMessage').mockResolvedValue(true);
    vi.spyOn(await import('@/lib/bots/telegram-connect'), 'receiveEverything').mockResolvedValue('ok' as never);
    const ask = await create({ graph: graph([start({ event: 'request' }), check('words', { words: ['朋友'] }), { kind: 'approve', accept: true, reason: '' }], 'n0 n1', 'n1 yes n2') });
    const knock = (bio: string) => receive({ chat_join_request: { chat: group, from: li, user_chat_id: 7, date: 1, bio } });
    await knock('路过');
    expect(decide).not.toHaveBeenCalled();
    await knock('朋友介绍');
    expect(decide).toHaveBeenCalledTimes(1);
    await remove(ask.body.canvas.id);

    const clean = await create({ graph: graph([start({ where: 'group', words: ['刷单'] }), { kind: 'recall' }, reply('别发广告')], 'n0 n1', 'n1 n2') });
    await receive({ message: { message_id: 30, date: 1, chat: group, from: li, text: '兼职刷单' } });
    expect(recall).toHaveBeenCalledTimes(1);
    expect(state.sent.map((x) => x.text)).toEqual(['别发广告']);
    // 删不掉就停下，不假装做过
    recall.mockResolvedValue(false);
    await receive({ message: { message_id: 31, date: 1, chat: group, from: li, text: '兼职刷单' } });
    expect(state.sent).toHaveLength(1);
    await remove(clean.body.canvas.id);
  });
});
