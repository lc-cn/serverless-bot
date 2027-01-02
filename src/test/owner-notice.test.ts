import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { hookBody, hookError, hookKind } from '@/lib/bots/hook-notice';
import { fillName } from '@/lib/bots/fill-name';
import { splitWords } from '@/lib/bots/match-words';
import type { BotSettings } from '@/lib/bots/bot-settings';
import type { CanvasLink, Graph, NodeData, StartData } from '@/lib/canvas/graph';
import { isWithin } from '@/lib/shared/work-hours';
import { SYSTEM_ROLES } from '@/types/auth';

/** 有人在等时主人能知道：进“等你回复”、发到主人那里、下班时先告诉对方 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-notice-'));
const state = vi.hoisted(() => ({
  user: { id: 'alice', permissions: [] as string[] },
  answer: 'AI 的回答',
  refuse: false,
  sent: [] as { to: string; text: string }[],
  hooks: [] as { url: string; body: { content?: { text: string } } }[],
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
vi.mock('@/lib/net/safe-fetch', async (original) => ({
  ...(await original<object>()),
  safeFetch: async () => (state.refuse ? new Response('bad key', { status: 401 }) : Response.json({ choices: [{ message: { role: 'assistant', content: state.answer } }] })),
}));
vi.mock('@/lib/http/outbound-fetch', () => ({
  outboundFetch: async (url: string, init: { body: string }) => {
    state.hooks.push({ url, body: JSON.parse(init.body) });
    return Response.json({ code: 0, msg: 'success' });
  },
}));

let data: typeof import('@/lib/persistence/data');
let db: (typeof import('@/lib/data-layer'))['db'];
let model = '';
const HOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-1';
const NOBODY = { type: 'private' as const, id: '', name: '' };
const start = (d: Partial<StartData> = {}): NodeData => ({
  kind: 'start', event: 'message', words: [], where: 'all', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 }, timezone: 'Asia/Shanghai', to: NOBODY, ...d,
});
/** 一步接一步，没有分支 */
const line = (...nodes: NodeData[]): Graph => ({
  nodes: nodes.map((d, i) => ({ id: `n${i}`, x: 0, y: 0, data: d })),
  links: nodes.slice(1).map((_, i) => ({ from: `n${i}`, out: 'out' as CanvasLink['out'], to: `n${i + 1}` })),
});
const ORDER = line(
  start({ words: ['预约'], where: 'private' }),
  { kind: 'ask', items: [{ key: 'phone', label: '电话', question: '留个电话吧' }, { key: 'custom', label: '哪天', question: '哪天来？' }] },
  { kind: 'reply', texts: ['都记下了'] },
);

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'alice', 1, '2026-01-01', '2026-01-01')");
  await data.saveBot({ id: 'b1', platform: 'telegram', name: '小店', enabled: true, config: { accessToken: 't' }, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
  const { createModel } = await import('@/lib/bots/auto-reply');
  model = await createModel('alice', { vendorKind: 'openai', vendorName: 'x', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' }, []);
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(async (target, message) => {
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
  state.sent.length = state.hooks.length = 0;
  state.answer = 'AI 的回答';
  state.refuse = false;
  await db.execute('DELETE FROM bot_canvases');
  await db.execute('DELETE FROM waiting_chats');
});

const set = async (patch: Partial<BotSettings>) => {
  const { DEFAULT_BOT_SETTINGS, saveBotSettings } = await import('@/lib/bots/bot-settings');
  await saveBotSettings('b1', { ...DEFAULT_BOT_SETTINGS, ...patch });
};
const flow = async (graph: Graph) => {
  const { POST } = await import('@/app/api/bots/[bot_id]/canvases/route');
  const res = await POST(new NextRequest('http://x/api', { method: 'POST', body: JSON.stringify({ name: '流程', enabled: true, graph }) }), { params: Promise.resolve({ bot_id: 'b1' }) });
  expect(await res.json()).not.toHaveProperty('error');
};
let update = 0;
/** 客人说一句话，返回机器人在这个聊天里说的 */
const say = async (from: number, text: string) => {
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const adapter = new TelegramAdapter();
  const bot = adapter.getOrCreateBot((await data.getBot('b1'))!);
  const id = ++update;
  const event = await adapter.parseEvent('b1', { update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), text, chat: { id: from, type: 'private' }, from: { id: from, first_name: '小李', is_bot: false } } }, {});
  const before = state.sent.length;
  await runWebhookFlowPipeline({ platform: 'telegram', botId: 'b1', event: event!, bot, traceId: 't' });
  return state.sent.slice(before).filter((x) => x.to === String(from)).map((x) => x.text);
};
const toOwner = () => state.sent.filter((x) => x.to === '99').map((x) => x.text);
const reasonOf = async (id: number) => (await db.queryOne<{ reason: string }>('SELECT reason FROM waiting_chats WHERE peer_id = ?', [String(id)]))?.reason;
/** 现在正好不在这个时段里 */
const closed = () => {
  const hour = (n: number) => `${String((new Date().getUTCHours() + n) % 24).padStart(2, '0')}:00`;
  return { from: hour(2), to: hour(3), days: [0, 1, 2, 3, 4, 5, 6], reply: '{名字}，明早回你' };
};

it('资料问齐了：进“等你回复”，把问到的一起告诉主人和飞书群', async () => {
  await set({ notifyTo: { type: 'private', id: '99', name: '我' }, notifyUrl: HOOK });
  await flow(ORDER);
  expect(await say(1, '我要预约')).toEqual(['留个电话吧']);
  expect(await say(1, '13800000000')).toEqual(['哪天来？']);
  expect(toOwner()).toEqual([]);
  expect(await say(1, '明天下午')).toEqual(['都记下了']);
  expect(await reasonOf(1)).toBe('filled');
  expect(toOwner()).toHaveLength(1);
  expect(toOwner()[0]).toContain('🔔 小李的资料问齐了\n我要预约\n电话：13800000000\n哪天：明天下午（');
  expect(state.hooks).toHaveLength(1);
  expect(state.hooks[0].body.content!.text).toContain('机器人「小店」');
  // 没点过“不用回了”，又约了一次也要说
  await say(1, '我要预约');
  await say(1, '周六');
  expect(toOwner()).toHaveLength(2);
});

it('流程里已经通知过同一个人，不再说第二遍；主人回以前不重复提醒', async () => {
  await set({ notifyTo: { type: 'private', id: '99', name: '我' } });
  await flow({ ...line(start({ words: ['人工'] }), { kind: 'human', to: { type: 'private', id: '99', name: '我' } }) });
  await say(2, '转人工');
  expect(await reasonOf(2)).toBe('human');
  expect(toOwner()).toHaveLength(1);
  // 机器人停着时后面的话照样转过来，也只有一份
  await say(2, '在吗');
  expect(toOwner()).toHaveLength(2);
});

it('AI 答不上来：通知主人一次；下班时先告诉对方，6 小时内只说一遍', async () => {
  await set({ notifyTo: { type: 'private', id: '99', name: '我' }, hours: closed(), timezone: 'UTC' });
  await flow(line(start(), { kind: 'ai', prompt: '客服', modelId: model }));
  expect(await say(3, '你好')).toEqual(['AI 的回答']);
  state.answer = '这个我不清楚。\n[[NO_ANSWER: 能开发票吗]]';
  expect(await say(3, '能开发票吗')).toEqual(['这个我不清楚。', '小李，明早回你']);
  expect(await say(3, '那能不能退')).toEqual(['这个我不清楚。']);
  expect(await reasonOf(3)).toBe('unsure');
  expect(toOwner()).toHaveLength(1);
  const { getRunLog } = await import('@/lib/kv/run-log');
  const log = await getRunLog([(await data.getBot('b1'))!], 10);
  expect(log.filter((x) => x.sender === '3').map((x) => x.needs)).toEqual(['unsure', 'unsure', undefined]);
  // 后来又说了别的，列表里给主人看的还是当时没答上的那句
  await db.execute("UPDATE waiting_chats SET marked_at = ? WHERE peer_id = '3'", [Date.now()]);
  state.answer = '好的';
  await new Promise((r) => setTimeout(r, 1100));
  await say(3, '谢谢');
  const { listThreads } = await import('@/lib/chat/threads');
  expect((await listThreads({ id: 'b1', platform: 'telegram' })).find((x) => x.id === '3')).toMatchObject({ waiting: 'unsure', asked: '那能不能退' });
});

it('Telegram 上点提醒下面的按钮：下一句话发给客人，不当成客人说的话', async () => {
  const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  const { callbackOf, extrasOf } = await import('@/lib/bots/reply-extras');
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  await set({ notifyTo: { type: 'private', id: '99', name: '我' } });
  await flow(line(start({ words: ['人工'] }), { kind: 'human', to: { type: 'private', id: '99', name: '我' } }));
  await say(41, '转人工');
  const shown = vi.mocked(TelegramBot.prototype.sendMessage).mock.calls.filter(([to]) => to.userId === '99').at(-1)![1];
  expect(extrasOf(shown).buttons.map((b) => b.text)).toEqual(['回他', '机器人接着答', '不用回了']);
  const press = async (i: number) => {
    const adapter = new TelegramAdapter();
    const bot = adapter.getOrCreateBot((await data.getBot('b1'))!);
    vi.spyOn(bot, 'callApi' as never).mockResolvedValue(true as never);
    const id = ++update;
    const event = await adapter.parseEvent('b1', { update_id: id, callback_query: { id: `c${id}`, from: { id: 99, first_name: '我', is_bot: false }, data: callbackOf(extrasOf(shown).buttons[i]), message: { message_id: 1, date: 1, chat: { id: 99, type: 'private' } } } }, {});
    await runWebhookFlowPipeline({ platform: 'telegram', botId: 'b1', event: event!, bot, traceId: 't' });
  };
  await press(0);
  expect(toOwner().at(-1)).toMatch(/^请说，你的下一句话会发给小李/);
  await say(99, '马上来');
  expect(state.sent.filter((x) => x.to === '41').at(-1)!.text).toBe('马上来');
  expect(toOwner().at(-1)).toMatch(/^已发给小李/);
  await press(2);
  expect(toOwner().at(-1)).toBe('好，小李不用回了。他再说话由机器人答。');
  expect(await reasonOf(41)).toBe('done');
});

it('连着两句都没答上来，只提醒一次', async () => {
  await set({ notifyTo: { type: 'private', id: '99', name: '我' } });
  await flow(line(start(), { kind: 'ai', prompt: '客服', modelId: model }));
  state.answer = '不清楚。\n[[NO_ANSWER: x]]';
  await Promise.all([say(8, '能开发票吗'), say(8, '谢谢')]);
  expect(toOwner()).toHaveLength(1);
});

it('早先就在等的人，机器人停着时又来说话，也要告诉主人；回过以后他道谢，不算还在等', async () => {
  const { markWaiting, getWaiting } = await import('@/lib/chat/waiting');
  const peer = { peerType: 'contact' as const, peerId: '61' };
  await set({ notifyTo: { type: 'private', id: '99', name: '我' } });
  await markWaiting('b1', peer, 'unsure');
  await new Promise((r) => setTimeout(r, 5));
  await set({ notifyTo: { type: 'private', id: '99', name: '我' }, paused: true });
  await say(61, '乐乐周日想请假');
  await say(61, '听到了吗');
  expect(toOwner()).toEqual([expect.stringMatching(/^🔔 小李 发来消息，机器人停着\n乐乐周日想请假/)]);
  await say(99, '回复：好的，已经记下');
  await say(99, '1');
  await say(61, '好的谢谢');
  expect(toOwner().at(-1)).toBe('💬 小李：好的谢谢');
  expect(await getWaiting('b1', peer)).toBeNull();
  await say(61, '还有一件事');
  expect(await getWaiting('b1', peer)).not.toBeNull();
});

it('下班留言记到“等你回复”，不再加一句休息时间的话', async () => {
  await set({ hours: closed(), timezone: 'UTC' });
  await flow(line(start(), { kind: 'reply', texts: ['下班了，明早回'], later: true }));
  expect(await say(4, '在吗')).toEqual(['下班了，明早回']);
  expect(await reasonOf(4)).toBe('left');
});

it('已经在等你时又填完一份资料，流程后面还叫了人，也照样告诉主人', async () => {
  await set({ notifyTo: { type: 'private', id: '99', name: '我' } });
  await flow(line(start({ words: ['预约'], where: 'private' }), { kind: 'ask', items: [{ key: 'custom', label: '哪天', question: '哪天来？' }] }, { kind: 'human', to: NOBODY }));
  await say(7, '我要取消预约');
  expect(toOwner()).toHaveLength(1);
  expect(await say(7, '我要预约')).toEqual(['哪天来？']);
  await say(7, '周六');
  expect(toOwner()).toHaveLength(2);
  expect(toOwner()[1]).toContain('资料问齐了');
});

it('“我要取消预约”不开始问资料；只问称呼的不打扰主人', async () => {
  await set({});
  await flow(ORDER);
  expect(await say(5, '我要取消预约')).toEqual(['收到，我转告一下，稍后有人回复你。']);
  // 没有别的流程能答，要主人来
  expect(await reasonOf(5)).toBe('human');
  await db.execute('DELETE FROM waiting_chats');
  await db.execute('DELETE FROM bot_canvases');
  await flow(line(start({ where: 'private' }), { kind: 'ask', items: [{ key: 'callName', label: '称呼', question: '怎么称呼？' }] }, { kind: 'reply', texts: ['你好{称呼}'] }));
  expect(await say(5, '你好')).toEqual(['怎么称呼？']);
  expect(await say(5, '我姓陈')).toEqual(['你好陈']);
  expect(await reasonOf(5)).toBeUndefined();
});

it('AI 出错不算用掉一次', async () => {
  await set({ aiDailyLimit: 1, aiLimitReply: '次数用完了' });
  await flow(line(start(), { kind: 'ai', prompt: '客服', modelId: model }));
  state.refuse = true;
  await say(6, '你好');
  state.refuse = false;
  expect(await say(6, '你好')).toEqual(['AI 的回答']);
  expect(await say(6, '再问一句')).toEqual(['次数用完了']);
});

it('改模型连接：坏密钥存不进去，说了仍然保存才存', async () => {
  const { PUT } = await import('@/app/api/llm/vendor-profiles/[id]/route');
  const { id } = (await data.getLlmVendorProfilesByOwner('alice'))[0];
  const put = async (body: object) => {
    const res = await PUT(new NextRequest('http://x/api', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
  };
  state.refuse = true;
  expect(await put({ apiKey: 'bad' })).toMatchObject({ status: 400, body: { canForce: true } });
  expect(await data.savedVendorKey(id, 'alice')).toBe('k');
  expect((await put({ name: '改个名' })).status).toBe(200);
  expect((await put({ apiKey: 'bad', force: true })).status).toBe(200);
  state.refuse = false;
  const ok = await put({ apiKey: 'good' });
  expect(ok.status).toBe(200);
  expect(JSON.stringify(ok.body)).not.toContain('good');
  await expect(data.savedVendorKey(id, 'bob')).rejects.toThrow();
});

it('群机器人只认那几家的地址', () => {
  expect(hookKind(HOOK)).toBe('feishu');
  expect(hookKind('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1')).toBe('wecom');
  expect(hookKind('https://oapi.dingtalk.com/robot/send?access_token=1')).toBe('dingtalk');
  for (const bad of ['', 'http://open.feishu.cn/open-apis/bot/v2/hook/a', 'https://open.feishu.cn.evil.com/open-apis/bot/v2/hook/a', 'https://qyapi.weixin.qq.com@127.0.0.1/cgi-bin/webhook/send', 'https://oapi.dingtalk.com:8443/robot/send', 'https://oapi.dingtalk.com/other']) expect([bad, hookKind(bad)]).toEqual([bad, null]);
  expect(hookBody('wecom', 'x')).toEqual({ msgtype: 'text', text: { content: 'x' } });
  expect(JSON.stringify(hookBody('feishu', '<at user_id="all">'))).not.toContain('<at');
  expect(hookError('feishu', { code: 19001, msg: 'param invalid' })).toBe('19001 param invalid');
  expect(hookError('dingtalk', { errcode: 0 })).toBeNull();
});

it('分词、换名字、人工时间', () => {
  expect(splitWords('地址 在哪，怎么走;电话')).toEqual(['地址', '在哪', '怎么走', '电话']);
  expect(splitWords('business hours, open')).toEqual(['business hours', 'open']);
  expect(splitWords('加 我 微 信')).toEqual(['加 我 微 信']);
  expect(fillName('你好{名字}，欢迎', '小李')).toBe('你好小李，欢迎');
  expect(fillName('你好，{名字}！', '')).toBe('你好！');
  expect(fillName('谢谢{称呼}的支持', '')).toBe('谢谢的支持');
  expect(fillName('Hi ${name} and {name}', 'A${b}')).toBe('Hi ${name} and A＄{b}');
  expect(fillName('  没有名字 ', '')).toBe('  没有名字 ');
  const night = { from: '22:00', to: '02:00', days: [5] };
  expect(isWithin(night, 'UTC', new Date('2026-12-26T01:00:00Z'))).toBe(true);
  expect(isWithin(night, 'UTC', new Date('2026-12-25T01:00:00Z'))).toBe(false);
});
