import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';

/** 机器人页面和定时消息背后的接口 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-setup-'));
const member = SYSTEM_ROLES.MEMBER.permissions;
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: [] as string[] } }));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

let data: typeof import('@/lib/persistence/data');
let settings: typeof import('@/lib/platform-settings');

const bot = (id: string, ownerId: string, platform = 'telegram') => ({
  id, platform, name: `bot-${id}`, enabled: true, config: { accessToken: 't' }, ownerId, createdAt: 1, updatedAt: 1,
});
const as = (id: string, permissions = member) => (state.user = { id, permissions });
const request = (body: unknown) => new NextRequest('http://test.local/api', { method: 'POST', body: JSON.stringify(body) });
const read = async (res: Response) => ({ status: res.status, body: await res.json() });

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  settings = await import('@/lib/platform-settings');
  for (const id of ['alice', 'bob', 'carol']) {
    await db.execute(
      'INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01'],
    );
    await data.saveBot(bot(`${id}-1`, id));
  }
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => void as('alice'));

describe('定时消息', () => {
  const message = { type: 'group', id: '-100', name: '客户群', text: '早上好\n记得交日报' };
  const create = async (body: object) => {
    const { POST } = await import('@/app/api/scheduled-tasks/route');
    return read(await POST(request({ botId: 'alice-1', cronExpr: '0 9 * * *', timezone: 'Asia/Shanghai', message, ...body })));
  };
  const on = (id: string) => ({ params: Promise.resolve({ id }) });
  const patch = async (id: string, body: object) =>
    read(await (await import('@/app/api/scheduled-tasks/[id]/route')).PATCH(request(body), on(id)));
  const remove = async (id: string) =>
    read(await (await import('@/app/api/scheduled-tasks/[id]/route')).DELETE(request({}), on(id)));
  const ownJobs = async (id: string) => (await data.listJobsForUser(id)).filter((j) => j.ownerId === id);
  const list = async () => (await read(await (await import('@/app/api/scheduled-tasks/route')).GET())).body.tasks;

  it('直接给内容就能建，改内容、删除时一起处理背后的流水线', async () => {
    const { status, body } = await create({});
    expect(status).toBe(200);
    const shown = ({ text, ...to }: typeof message) => ({ text, targets: [to] });
    expect(await list()).toMatchObject([{ name: '早上好 记得交日报', message: shown(message) }]);

    const next = { ...message, type: 'private', id: '7', name: '小明', text: '晚安' };
    expect((await patch(body.task.id, { message: next, cronExpr: '0 22 * * *' })).status).toBe(200);
    expect(await list()).toMatchObject([{ name: '晚安', cronExpr: '0 22 * * *', message: shown(next) }]);
    expect(await ownJobs('alice')).toHaveLength(1);

    as('bob');
    expect((await patch(body.task.id, { message })).status).toBe(404);
    await remove(body.task.id);
    as('alice');
    expect(await list()).toHaveLength(1);

    await remove(body.task.id);
    expect(await list()).toEqual([]);
    expect(await ownJobs('alice')).toEqual([]);
  });

  it('不能用别人的机器人，缺内容或收件人时不保存', async () => {
    expect((await create({ botId: 'bob-1' })).status).toBe(403);
    expect((await create({ message: { ...message, text: ' ' } })).status).toBe(400);
    expect((await create({ message: { ...message, id: '' } })).status).toBe(400);
    expect((await create({ cronExpr: '每天' })).status).toBe(400);
    expect(await ownJobs('alice')).toEqual([]);
  });

  it('超过数量上限时不留下流水线', async () => {
    const { savePlatformSettings, DEFAULT_PLATFORM_SETTINGS } = settings;
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS, maxScheduledTasksPerUser: 1 });
    const first = await create({});
    expect((await create({})).status).toBe(403);
    expect(await ownJobs('alice')).toHaveLength(1);
    await remove(first.body.task.id);
    await savePlatformSettings({ ...DEFAULT_PLATFORM_SETTINGS });
  });

  it('机器人停用后可以关掉定时，不能再打开', async () => {
    const { body } = await create({});
    await data.saveBot({ ...bot('alice-1', 'alice'), enabled: false });
    expect((await patch(body.task.id, { enabled: false })).status).toBe(200);
    expect((await patch(body.task.id, { enabled: true })).status).toBe(404);
    await data.saveBot(bot('alice-1', 'alice'));
    await remove(body.task.id);
  });

  it('用户自己写的流水线不能当成消息改，也不会被一起删掉', async () => {
    const { body } = await create({});
    const [job] = await ownJobs('alice');
    await data.saveJob({ ...job, id: 'mine', steps: job.steps.map((s) => ({ ...s, id: 'mine-step' })) });
    const own = await create({ message: undefined, jobId: 'mine', name: '我的' });
    expect(own.status).toBe(200);
    expect((await list()).find((t: { id: string }) => t.id === own.body.task.id).message).toBeNull();
    expect((await patch(own.body.task.id, { message })).status).toBe(400);
    await remove(own.body.task.id);
    await remove(body.task.id);
    expect((await ownJobs('alice')).map((j) => j.id)).toEqual(['mine']);
  });

  it('流程也在用这条流水线时，改定时消息不影响流程发的内容', async () => {
    const { body } = await create({});
    const [flow] = await data.listFlowsForUser('alice');
    expect(flow).toBeUndefined();
    await data.saveFlow({
      id: 'f', name: 'f', enabled: true, ownerId: 'alice', eventType: 'message', priority: 100, triggerIds: [], targetKind: 'job',
      llmAgentId: null, jobIds: [body.task.jobId], haltLowerPriorityAfterMatch: false, createdAt: 1, updatedAt: 1,
    });
    const changed = await patch(body.task.id, { message: { ...message, text: '改过' } });
    expect(changed.body.task.jobId).not.toBe(body.task.jobId);
    expect((await data.getJobForUser(body.task.jobId, 'alice'))!.steps[0].config.content).toBe(message.text);
    expect(await list()).toMatchObject([{ message: { text: '改过' } }]);
    await data.deleteFlow('f', 'alice');
    await remove(body.task.id);
  });

  it('选的时间和 Cron 能互相转换，认不出的留给自定义', async () => {
    const { fromCron, toCron, REPEATS } = await import('@/lib/shared/schedule-time');
    for (const repeat of REPEATS) {
      const cron = toCron({ repeat, time: '08:05', weekday: 0, day: 31, date: '2026-12-30' });
      expect(toCron(fromCron(cron)!)).toBe(cron);
      expect(fromCron(cron)!.repeat).toBe(repeat);
    }
    expect(fromCron('0 20 * * 3,6,0')).toMatchObject({ repeat: 'weekly', weekday: 3, days: [3, 6, 0] });
    expect(toCron(fromCron('0 20 * * 6,3')!)).toBe('0 20 * * 3,6');
    for (const cron of ['*/5 * * * *', '0 9 1 1 *', '0 9 1 * 1', '0 9,18 * * *', '']) expect(fromCron(cron)).toBeNull();
  });
});

describe('回复', () => {
  const add = async (body: object) => {
    const { POST } = await import('@/app/api/bots/[bot_id]/replies/route');
    return read(await POST(request(body), { params: Promise.resolve({ bot_id: 'bob-1' }) }));
  };
  const change = async (flowId: string, body: object) => {
    const { PATCH } = await import('@/app/api/bots/[bot_id]/replies/[flow_id]/route');
    return read(await PATCH(request(body), { params: Promise.resolve({ bot_id: 'bob-1', flow_id: flowId }) }));
  };
  const replies = async () =>
    (await import('@/lib/bots/auto-reply')).listAutoReplies((await data.getBot('bob-1'))!);
  const say = async (text: string) => {
    const { runSandboxChatPipeline } = await import('@/lib/sandbox/run-chat-pipeline');
    return (await runSandboxChatPipeline({ userId: 'bob', text, botId: 'bob-1' })).outbound.map((o) => o.text);
  };
  beforeEach(() => void as('bob'));

  it('说到任何一个词就回复，几句里随机发一句；只在群里的不影响私聊', async () => {
    expect((await add({ words: ['地址', '在哪'], reply: { kind: 'text', texts: ['甲', '乙'] } })).status).toBe(200);
    expect((await add({ words: ['群规'], where: 'group', reply: { kind: 'text', texts: ['看公告'] } })).status).toBe(200);
    const got = new Set<string>();
    for (let i = 0; i < 40; i++) for (const text of await say(i % 2 ? '你们在哪' : '地址')) got.add(text);
    expect([...got].sort()).toEqual(['乙', '甲']);
    expect(await say('群规')).toEqual([]);
    expect(await replies()).toMatchObject([
      { words: ['群规'], where: 'group', texts: ['看公告'] },
      { words: ['地址', '在哪'], where: 'all', texts: ['甲', '乙'] },
    ]);
  });

  it('带引号和特殊符号的词、内容原样处理', async () => {
    const [, first] = await replies();
    const texts = ['他说 "好" \\ `x` }', '他说 "好" \\ `x` }'];
    expect((await change(first.id, { words: ['a.b', '(1+1)'], texts })).status).toBe(200);
    expect(await say('axb')).toEqual([]);
    expect(await say('(1+1)=?')).toEqual([texts[0]]);
    expect((await replies()).find((r) => r.id === first.id)).toMatchObject({ words: ['a.b', '(1+1)'], texts });
  });

  it('只管私聊的“所有消息”排在平时的回复前面，同样范围不能有两条', async () => {
    const text = (t: string) => ({ kind: 'text', texts: [t] });
    expect((await add({ reply: text('平时') })).status).toBe(200);
    expect(await say('随便')).toEqual(['平时']);
    const special = await add({ where: 'private', reply: text('私聊') });
    expect(special.status).toBe(200);
    expect(await say('随便')).toEqual(['私聊']);
    expect(await say('(1+1)=?')).not.toEqual(['私聊']);
    expect((await add({ where: 'private', reply: text('重复') })).status).toBe(409);
    expect((await add({ reply: text('重复') })).status).toBe(409);
    expect((await change(special.body.flow.id, { where: 'all' })).status).toBe(409);
    expect((await change(special.body.flow.id, { where: 'group' })).status).toBe(200);
    expect(await say('随便')).toEqual(['平时']);
  });

  it('换成另一种回复方式时沿用开关，不留下旧的', async () => {
    const before = await replies();
    const old = before.find((r) => r.kind !== 'advanced' && r.where === 'group' && r.words.length > 0)!;
    await change(old.id, { enabled: false });
    const swapped = await add({ words: ['群规'], where: 'group', replaces: old.id, reply: { kind: 'text', texts: ['新的'] } });
    expect(swapped.status).toBe(200);
    const after = await replies();
    expect(after).toHaveLength(before.length);
    expect(after.find((r) => r.id === old.id)).toBeUndefined();
    expect(after.find((r) => r.id === swapped.body.flow.id)).toMatchObject({ enabled: false, texts: ['新的'] });
    expect((await add({ words: ['x'], replaces: old.id, reply: { kind: 'text', texts: ['y'] } })).status).toBe(404);
  });
});

describe('我的机器人', () => {
  it('按有没有填地址、开没开、有没有回复显示状态', async () => {
    const { listBotItems } = await import('@/lib/bots/bot-list');
    const { markWebhookSeen } = await import('@/lib/bots/webhook-seen');
    const states = async (...bots: ReturnType<typeof bot>[]) => (await listBotItems(bots, 'zh-CN')).map((b) => b.state);
    const qq = bot('carol-qq', 'carol', 'qq');
    expect(await states(bot('bob-1', 'bob'), bot('carol-1', 'carol'), { ...bot('carol-1', 'carol'), enabled: false }, qq)).toEqual([
      'on', 'silent', 'off', 'address',
    ]);
    await markWebhookSeen('carol-qq');
    expect(await states(qq)).toEqual(['silent']);
  });

  it('等主人回的和别的会话分开列，没人来过的单独标出', async () => {
    const { listBotItems } = await import('@/lib/bots/bot-list');
    const { db } = await import('@/lib/data-layer');
    const { saveBot } = await import('@/lib/persistence/data');
    const qq = { ...bot('dave-qq', 'carol', 'qq'), createdAt: 1, updatedAt: 1 };
    await saveBot(qq);
    expect((await listBotItems([qq], 'zh-CN'))[0]).toMatchObject({ quiet: true, recent: [], waiting: [] });
    const add = (id: string, peer: string, role: string, ago: number) =>
      db.execute('INSERT INTO messages (id, platform, bot_id, peer_id, peer_type, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        id, 'qq', 'dave-qq', peer, 'contact', role, id, new Date(Date.now() - ago * 60_000).toISOString(),
      ]);
    await add('m1', 'answered', 'user', 9);
    await add('m2', 'answered', 'bot', 8);
    await add('m3', 'left', 'user', 5);
    const [item] = await listBotItems([qq], 'zh-CN');
    expect(item.quiet).toBe(false);
    expect(item.waiting.map((x) => x.id)).toEqual(['left']);
    expect(item.recent.map((x) => x.id)).toEqual(['answered']);
  });
});

describe('Telegram 群成员变化', () => {
  const message = (extra: object) => ({
    update_id: 1,
    message: { message_id: 1, date: 1, chat: { id: -100, type: 'supergroup', title: '客户群' }, from: { id: 1, first_name: '管理员' }, ...extra },
  });
  const parse = async (update: object) => {
    const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
    return new TelegramAdapter().parseEvent('b', update, {});
  };
  const person = (id: number, first_name: string, is_bot = false) => ({ id, first_name, is_bot });

  it('进群和离群是通知，机器人进群不算', async () => {
    expect(await parse(message({ new_chat_members: [person(7, '小李'), person(8, '小王'), person(9, 'x', true)] }))).toMatchObject({
      type: 'notice', subType: 'group_member_increase', groupId: '-100', sender: { userId: '7', nickname: '小李、小王' },
    });
    expect(await parse(message({ left_chat_member: person(7, '小李') }))).toMatchObject({ subType: 'group_member_decrease' });
    // 机器人自己进群只用来记下群
    const added = await parse(message({ new_chat_members: [person(9, 'x', true)] }));
    expect(added).toMatchObject({ type: 'notice', recordOnly: true, groupName: '客户群' });
    const { cacheWebhookChatDirectory } = await import('@/lib/webhook/process-webhook-flows');
    const { getChatStore } = await import('@/lib/persistence');
    await cacheWebhookChatDirectory({ platform: 'telegram', botId: 'alice-1', event: added! });
    expect(await getChatStore().listGroups({ platform: 'telegram', botId: 'alice-1' })).toMatchObject([{ id: '-100', name: '客户群' }]);
    expect(await getChatStore().listContacts({ platform: 'telegram', botId: 'alice-1' })).toEqual([]);
    expect(await parse(message({ left_chat_member: person(9, 'x', true) }))).toBeNull();
  });

  it('群消息带群名称，通知的回复发到群里', async () => {
    expect(await parse(message({ text: '你好' }))).toMatchObject({ type: 'message', groupId: '-100', groupName: '客户群' });
    const { TelegramBot } = await import('@/adapters/telegram/bot');
    const tg = new TelegramBot(bot('b', 'bob'));
    const send = vi.spyOn(tg, 'sendMessage').mockResolvedValue({ success: true });
    await tg.reply((await parse(message({ new_chat_members: [person(7, '小李')] })))!, [{ type: 'text', data: { text: '欢迎' } }]);
    expect(send.mock.calls[0][0]).toMatchObject({ type: 'group', groupId: '-100' });
  });
});
