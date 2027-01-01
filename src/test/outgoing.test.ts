import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 定时消息：到点排队再发，没发成的重试或告诉主人，晚了太久的不发，不重复发 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-outgoing-'));
const session = vi.hoisted(() => ({ id: 'alice' }));
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: (run: () => unknown) => void later.push(run) }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: session.id, permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-key';
const OWNER = '900';
const MINUTE = 60_000;
/** 2027-01-04 09:00，北京时间 */
const NINE = Date.parse('2027-01-04T01:00:00Z');

let sent: { to: string; text: string }[] = [];
/** 平台收到的原样 */
let bodies: Record<string, unknown>[] = [];
/** 平台怎么回答；返回 Error 表示连接断了 */
let respond: (to: string, text: string) => object | Error;
const ok = { ok: true, result: { message_id: 1 } };
/** 说成功了，回应却没收完 */
const cut = {};
const refuse = (description: string) => ({ ok: false, description });

let db: typeof import('@/lib/data-layer').db;
let data: typeof import('@/lib/persistence/data');
let tick: typeof import('@/app/api/internal/cron/tick/route').POST;
let tasks: typeof import('@/app/api/scheduled-tasks/route');
let one: typeof import('@/app/api/scheduled-tasks/[id]/route');
let runsOf: typeof import('@/app/api/scheduled-tasks/[id]/runs/route').GET;
let retry: typeof import('@/app/api/scheduled-tasks/[id]/retry/route').POST;
let tryOut: typeof import('@/app/api/scheduled-tasks/test/route').POST;
let saveBotSettings: typeof import('@/lib/bots/bot-settings').saveBotSettings;
let defaults: import('@/lib/bots/bot-settings').BotSettings;

const config = (id: string, platform: string) =>
  ({ id, platform, name: '小助手', enabled: true, ownerId: 'alice', config: { accessToken: '9:t', token: 't', secret: 's' }, createdAt: 1, updatedAt: 1 }) as BotConfig;
const req = (body: object = {}, method = 'POST') => new NextRequest('http://t/api', { method, body: JSON.stringify(body) });
const on = (id: string) => ({ params: Promise.resolve({ id }) });
const group = (id: string) => ({ type: 'group', id, name: `群${id}` });

const at = (time: number) => vi.setSystemTime(time);
const flush = async () => {
  for (let run = later.shift(); run; run = later.shift()) await run();
};
/** 每分钟一次的检查，连同响应之后做的事 */
const minute = async (time: number) => {
  at(time);
  const res = await (await tick(new NextRequest('http://t/tick', { method: 'POST', headers: { 'x-cron-tick-secret': 'cron' } }))).json();
  await flush();
  return res;
};
const create = async (body: object = {}, time = NINE - 3600_000) => {
  at(time);
  const res = await tasks.POST(req({ botId: 'tg', cronExpr: '0 9 * * *', timezone: 'Asia/Shanghai', message: { targets: [group('1')], text: '早上好' }, ...body }));
  const json = await res.json();
  expect(json, JSON.stringify(json)).toMatchObject({ success: true });
  return json.task.id as string;
};
const runs = async (id: string) => (await (await runsOf(new NextRequest('http://t/api'), on(id))).json()).runs as { outcome: string; errorMessage?: string; targets?: { name: string; state: string }[] }[];
const outcomes = async (id: string) => (await runs(id)).map((r) => r.outcome);
const toldOwner = () => sent.filter((x) => x.to === OWNER).map((x) => x.text);
const toOthers = () => sent.filter((x) => x.to !== OWNER);

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('CRON_TICK_SECRET', 'cron');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: NINE - 3600_000 });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')", [id, `${id}@test.local`, id]);
  }
  data = await import('@/lib/persistence/data');
  ({ saveBotSettings, DEFAULT_BOT_SETTINGS: defaults } = await import('@/lib/bots/bot-settings'));
  tasks = await import('@/app/api/scheduled-tasks/route');
  one = await import('@/app/api/scheduled-tasks/[id]/route');
  runsOf = (await import('@/app/api/scheduled-tasks/[id]/runs/route')).GET;
  retry = (await import('@/app/api/scheduled-tasks/[id]/retry/route')).POST;
  tryOut = (await import('@/app/api/scheduled-tasks/test/route')).POST;
  tick = (await import('@/app/api/internal/cron/tick/route')).POST;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    bodies.push(body);
    const to = url.startsWith('https://open.feishu.cn') ? 'feishu' : String(body.chat_id);
    const text = body.text ?? body.content?.text;
    const answer = respond(to, text);
    if (answer instanceof Error) throw answer;
    if (to === 'feishu' || (answer as typeof ok).ok) sent.push({ to, text });
    if (answer === cut) return new Response('{"code":');
    return Response.json(to === 'feishu' ? { code: 0 } : answer);
  });
});

beforeEach(async () => {
  bodies = [];
  session.id = 'alice';
  sent = [];
  later.length = 0;
  respond = () => ok;
  (globalThis as { __noticePace?: Map<string, unknown> }).__noticePace?.clear();
  for (const table of ['outgoing_targets', 'outgoing', 'scheduled_tasks', 'jobs', 'messages', 'contacts']) await db.execute(`DELETE FROM ${table}`);
  for (const bot of [config('tg', 'telegram'), config('mp', 'wechat_mp')]) await data.saveBot(bot);
  await saveBotSettings('tg', { ...defaults, notifyTo: { type: 'private', id: OWNER, name: '我' } });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('到点发给选好的每一个，飞书的群也能发，地址不出现在接口和数据库里', async () => {
  const id = await create({ message: { targets: [group('1'), { type: 'private', id: '2', name: '小明' }, { type: 'hook', name: '值班群', address: FEISHU }], text: '{名字}，早上好 @everyone' } });
  await (await import('@/lib/persistence')).getChatStore().upsertContact({ platform: 'telegram', botId: 'tg', contact: { id: '2', name: '小明' } });
  expect(await minute(NINE - MINUTE)).toMatchObject({ queued: 0 });
  expect(await minute(NINE)).toMatchObject({ queued: 1 });
  expect(sent.map((x) => x.to).sort()).toEqual(['1', '2', 'feishu']);
  expect(sent.find((x) => x.to === '2')!.text).toBe('小明，早上好 @everyone');
  expect(sent.find((x) => x.to === '1')!.text).toContain('早上好 @everyone');
  expect(await outcomes(id)).toEqual(['ok']);
  await minute(NINE + MINUTE);
  expect(sent).toHaveLength(3);

  const list = await (await tasks.GET()).text();
  expect(list).toContain('值班群');
  for (const table of ['steps', 'outgoing', 'outgoing_targets']) expect(JSON.stringify(await db.query(`SELECT * FROM ${table}`))).not.toContain('secret-key');
  expect(JSON.stringify(await db.query('SELECT * FROM outgoing'))).not.toContain('早上好');

  // 改内容时不用再填一遍地址
  const saved = JSON.parse(list).tasks[0].message;
  expect(JSON.stringify(saved)).not.toContain('address');
  expect((await one.PATCH(req({ message: { ...saved, text: '改过了' } }, 'PATCH'), on(id))).status).toBe(200);
  await minute(NINE + 24 * 3600_000);
  expect(sent.at(-1)).toMatchObject({ to: 'feishu', text: '改过了' });
});

it('确定没发出去的再试；试过几次还不行，告诉主人是谁没收到、为什么', async () => {
  const id = await create({ message: { targets: [group('1'), group('2')], text: '早上好' } });
  respond = (to) => (to === '2' ? refuse('Bad Request: something odd') : ok);
  await minute(NINE);
  expect(await outcomes(id)).toEqual(['running']);
  respond = () => ok;
  await minute(NINE + MINUTE);
  expect(toOthers().map((x) => x.to)).toEqual(['1', '2']);
  expect(await outcomes(id)).toEqual(['ok']);
  expect(toldOwner()).toEqual([]);

  const day = NINE + 24 * 3600_000;
  respond = (to) => (to === '2' ? refuse('Bad Request: something odd') : ok);
  for (let i = 0; i < 10; i++) await minute(day + i * MINUTE);
  expect(await outcomes(id)).toEqual(['partial', 'ok']);
  expect(toldOwner()).toHaveLength(1);
  expect(toldOwner()[0]).toMatch(/只发出了一部分[^]*群2：Bad Request: something odd[^]*https:\/\/bot\.test\/schedule/);

  // 只补没收到的那个，连点两下只发一次
  respond = () => ok;
  sent = [];
  const clicks = [(await retry(req(), on(id))).status, (await retry(req(), on(id))).status];
  await flush();
  expect(clicks).toEqual([200, 409]);
  expect(toOthers().map((x) => x.to)).toEqual(['2']);
  expect((await outcomes(id))[0]).toBe('ok');
});

it('没等到回应、发到一半断了的不再发，写成不确定', async () => {
  const id = await create({ message: { targets: [group('1')], text: '早上好' } });
  respond = (to) => (to === '1' ? Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) : ok);
  await minute(NINE);
  respond = () => ok;
  await minute(NINE + MINUTE);
  expect(toOthers()).toEqual([]);
  expect(await outcomes(id)).toEqual(['unsure']);
  expect(toldOwner()[0]).toContain('不确定有没有送到');
  expect((await retry(req(), on(id))).status).toBe(409);

  // 占住以后程序停了
  const other = await create({ message: { targets: [group('5')], text: '二' } });
  respond = (to) => (to === '5' ? refuse('odd') : ok);
  await minute(NINE + 24 * 3600_000);
  await db.execute("UPDATE outgoing_targets SET state = 'sending', lease_until = ? WHERE state = 'todo'", [Date.now() + 2 * MINUTE]);
  respond = () => ok;
  await minute(NINE + 24 * 3600_000 + MINUTE);
  expect(await outcomes(other)).toEqual(['running']);
  await minute(NINE + 24 * 3600_000 + 3 * MINUTE);
  expect(toOthers().filter((x) => x.to === '5')).toEqual([]);
  expect(await outcomes(other)).toEqual(['unsure']);
});

it('长内容只发出前面几段的不从头再发；连不上平台的会再试', async () => {
  const id = await create({ message: { targets: [group('1')], text: '早' } });
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  const { sendTo } = await import('@/lib/notices/deliver');
  let n = 0;
  respond = () => (++n === 1 ? ok : refuse('Bad Request: odd'));
  const result = await sendTo(new TelegramBot(config('x', 'telegram')), { type: 'group', id: '1', name: '' }, { message: [{ type: 'text', data: { text: 'a'.repeat(5000) } }] });
  expect(result).toMatchObject({ success: false, partial: { sent: 'a'.repeat(4096), unsent: 'a'.repeat(904) } });

  sent = [];
  respond = (to) => (to === '1' ? new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }) : ok);
  await minute(NINE);
  respond = () => ok;
  await minute(NINE + MINUTE);
  expect(toOthers()).toHaveLength(1);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('平台说太快时按它说的等；被移出群的不再试', async () => {
  const id = await create({ message: { targets: [group('1'), group('2')], text: '早' } });
  respond = (to) => (to === '1' ? refuse('Too Many Requests: retry after 150') : to === '2' ? refuse('Forbidden: bot was kicked from the group chat') : ok);
  await minute(NINE);
  respond = () => ok;
  await minute(NINE + 2 * MINUTE);
  expect(toOthers()).toEqual([]);
  await minute(NINE + 3 * MINUTE);
  expect(toOthers().map((x) => x.to)).toEqual(['1']);
  expect(await outcomes(id)).toEqual(['partial']);
  expect(toldOwner()[0]).toContain('机器人不在群里');
});

it('晚半小时以内照发，再晚就不发，告诉主人一次，点补发才发', async () => {
  const id = await create();
  expect(await minute(NINE + 29 * MINUTE)).toMatchObject({ queued: 1 });
  expect(toOthers()).toHaveLength(1);

  const day = NINE + 24 * 3600_000;
  expect(await minute(day + 3 * 3600_000)).toMatchObject({ late: 1, queued: 0 });
  await minute(day + 3 * 3600_000 + MINUTE);
  expect(toOthers()).toHaveLength(1);
  expect(toldOwner()).toHaveLength(1);
  expect(toldOwner()[0]).toContain('晚了太久就没有发');
  expect(await outcomes(id)).toEqual(['late', 'ok']);

  session.id = 'bob';
  expect((await retry(req(), on(id))).status).toBe(404);
  session.id = 'alice';
  const clicks = await Promise.all([retry(req(), on(id)), retry(req(), on(id))]);
  await flush();
  expect(clicks.some((x) => x.status === 200)).toBe(true);
  expect(toOthers()).toHaveLength(2);
  expect((await outcomes(id))[0]).toBe('ok');

  // 每小时一次的停了三小时：最近一次才过去十分钟，照发，不说晚了
  const hourly = await create({ cronExpr: '0 * * * *' }, day + 4 * 3600_000 + MINUTE);
  sent = [];
  expect(await minute(day + 7 * 3600_000 + 10 * MINUTE)).toMatchObject({ late: 0, queued: 1 });
  expect(await outcomes(hourly)).toEqual(['ok']);
});

it('排好以后、写完收件人以前断了，接着做，不多发也不少发', async () => {
  const id = await create({ message: { targets: [group('1'), group('2')], text: '早' } });
  const execute = db.execute.bind(db);
  for (const stop of ['outgoing_targets', 'scheduled_task_runs', "SET status = 'ready'", 'SET last_run_at']) {
    at(NINE);
    await db.execute('UPDATE scheduled_tasks SET last_run_at = NULL WHERE id = ?', [id]);
    for (const table of ['outgoing_targets', 'outgoing', 'scheduled_task_runs']) await db.execute(`DELETE FROM ${table}`);
    sent = [];
    let broken = false;
    const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
      if (!broken && sql.includes(stop)) {
        broken = true;
        throw new Error('crashed');
      }
      return execute(sql, args);
    });
    await minute(NINE);
    spy.mockRestore();
    expect(broken, stop).toBe(true);
    await minute(NINE + MINUTE);
    await minute(NINE + 2 * MINUTE);
    expect(toOthers().map((x) => x.to).sort(), stop).toEqual(['1', '2']);
    expect(await outcomes(id), stop).toEqual(['ok']);
  }
});

it('两个检查同时来，只发一次', async () => {
  const id = await create();
  at(NINE);
  const call = () => tick(new NextRequest('http://t/tick', { method: 'POST', headers: { 'x-cron-tick-secret': 'cron' } }));
  await Promise.all([call(), call()]);
  await Promise.all(later.splice(0).map((run) => run()));
  await minute(NINE + MINUTE);
  expect(toOthers()).toHaveLength(1);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('机器人停着时不发、不提醒，恢复后不补；排好以后改了或停用了的不再发', async () => {
  const id = await create();
  await saveBotSettings('tg', { ...defaults, notifyTo: { type: 'private', id: OWNER, name: '我' }, paused: true });
  expect(await minute(NINE)).toMatchObject({ skipped: 1, queued: 0 });
  await saveBotSettings('tg', { ...defaults, notifyTo: { type: 'private', id: OWNER, name: '我' } });
  await minute(NINE + 5 * MINUTE);
  expect(sent).toEqual([]);

  const day = NINE + 24 * 3600_000;
  respond = () => refuse('odd');
  await minute(day);
  respond = () => ok;
  expect((await one.PATCH(req({ message: { targets: [group('3')], text: '新的' } }, 'PATCH'), on(id))).status).toBe(200);
  await minute(day + 2 * MINUTE);
  expect(toOthers()).toEqual([]);
  expect((await outcomes(id))[0]).toBe('skipped');

  // 停用再打开，不补发停用期间的
  await one.PATCH(req({ enabled: false }, 'PATCH'), on(id));
  at(day + 24 * 3600_000 + 10 * MINUTE);
  await one.PATCH(req({ enabled: true }, 'PATCH'), on(id));
  await minute(day + 24 * 3600_000 + 11 * MINUTE);
  expect(toOthers()).toEqual([]);

  // 删掉以后什么都不留
  await one.DELETE(req({}, 'DELETE'), on(id));
  expect(await db.query('SELECT id FROM outgoing')).toEqual([]);
});

it('排着的时候过了时间，不再发，主人可以补', async () => {
  const id = await create();
  respond = () => refuse('Too Many Requests: retry after 1500');
  await minute(NINE);
  respond = () => ok;
  // 服务器停了两个小时
  await minute(NINE + 2 * 3600_000);
  expect(toOthers()).toEqual([]);
  expect(await outcomes(id)).toEqual(['late']);
  expect((await retry(req(), on(id))).status).toBe(200);
  await flush();
  expect(toOthers()).toHaveLength(1);
});

it('还没执行数据库迁移时照以前的办法发，不耽误', async () => {
  const id = await create({ message: { targets: [group('1'), group('2')], text: '早' } });
  await db.execute('ALTER TABLE outgoing RENAME TO outgoing_gone');
  try {
    expect(await minute(NINE)).toMatchObject({ pipelines: 1, errors: [] });
    expect(toOthers().map((x) => x.to)).toEqual(['1', '2']);
    expect(await outcomes(id)).toEqual(['ok']);
    expect((await one.PATCH(req({ enabled: false }, 'PATCH'), on(id))).status).toBe(200);
  } finally {
    await db.execute('ALTER TABLE outgoing_gone RENAME TO outgoing');
  }
});

it('自己写的流程在响应之后运行，晚了也能补；出错告诉主人', async () => {
  await create();
  const [job] = await data.listJobsForUser('alice');
  await data.saveJob({ ...job, id: 'mine', steps: job.steps.map((s) => ({ ...s, id: 'mine-step' })) });
  const id = await create({ message: undefined, jobId: 'mine', name: '日报' });
  await db.execute("DELETE FROM scheduled_tasks WHERE id <> ?", [id]);
  expect(await minute(NINE)).toMatchObject({ pipelines: 1 });
  expect(await outcomes(id)).toEqual(['ok']);
  await minute(NINE + 26 * 3600_000);
  expect(await outcomes(id)).toEqual(['late', 'ok']);
  sent = [];
  expect((await retry(req(), on(id))).status).toBe(200);
  expect((await retry(req(), on(id))).status).toBe(409);
  await flush();
  expect(toOthers()).toHaveLength(1);
  respond = (to) => (to === OWNER ? ok : refuse('odd'));
  await minute(NINE + 48 * 3600_000);
  expect((await outcomes(id))[0]).toBe('error');
  expect(toldOwner().at(-1)).toContain('没发出去');
});

it('试发只发给选中的一个，不算进发送记录，别人的机器人不行', async () => {
  const id = await create({ message: { targets: [{ type: 'hook', name: '值班群', address: FEISHU }], text: '早' } });
  const hook = (await (await tasks.GET()).json()).tasks[0].message.targets[0];
  expect((await tryOut(req({ botId: 'tg', taskId: id, to: hook, text: '早' }))).status).toBe(200);
  expect(sent).toEqual([{ to: 'feishu', text: '【试发】早' }]);
  expect(await runs(id)).toEqual([]);
  expect((await tryOut(req({ botId: 'tg', to: hook, text: '早' }))).status).toBe(400);
  expect((await tryOut(req({ botId: 'tg', to: { type: 'hook', name: '', address: 'https://evil.test/x' }, text: '早' }))).status).toBe(400);
  // 公众号不能主动发，飞书的群照样能发
  expect((await tryOut(req({ botId: 'mp', to: { type: 'hook', name: '', address: FEISHU }, text: '早' }))).status).toBe(200);
  session.id = 'bob';
  expect((await tryOut(req({ botId: 'tg', to: group('1'), text: '早' }))).status).toBe(403);
});

it('改过内容以后，不能再按旧内容补发', async () => {
  const id = await create({ message: { targets: [group('1'), group('2')], text: '旧的' } });
  respond = (to) => (to === '2' ? refuse('Forbidden: bot was kicked from the group chat') : ok);
  await minute(NINE);
  expect(await outcomes(id)).toEqual(['partial']);
  respond = () => ok;
  await one.PATCH(req({ message: { targets: [group('1'), group('2')], text: '新的' } }, 'PATCH'), on(id));
  sent = [];
  expect((await retry(req(), on(id))).status).toBe(409);
  await flush();
  expect(sent).toEqual([]);

  // 在流程页改的也一样
  respond = (to) => (to === '2' ? refuse('Forbidden: bot was kicked from the group chat') : ok);
  await minute(NINE + 24 * 3600_000);
  respond = () => ok;
  const [job] = await data.listJobsForUser('alice');
  const { PUT } = await import('@/app/api/jobs/[id]/route');
  expect((await PUT(req({ steps: job.steps }, 'PUT'), on(job.id))).status).toBe(200);
  expect((await retry(req(), on(id))).status).toBe(409);
});

it('发的时候正好停了：没发成的不再试，恢复后能补；不确定的照实写', async () => {
  const late = await create();
  await minute(NINE + 2 * 3600_000);
  for (const [n, error, outcome] of [[1, refuse('odd'), 'skipped'], [2, Object.assign(new Error('aborted due to timeout'), { name: 'TimeoutError' }), 'unsure']] as const) {
    at(NINE + 2 * 3600_000 + n * 5000);
    expect((await retry(req(), on(late))).status).toBe(200);
    respond = () => error;
    const { cancelOutgoing } = await import('@/lib/notices/outbox');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await cancelOutgoing({ kind: 'schedule', id: late }, 'botOff');
      return real(...args);
    });
    await flush();
    vi.stubGlobal('fetch', real);
    respond = () => ok;
    expect((await outcomes(late))[0]).toBe(outcome);
  }
});

it('发到钉钉的长内容，每一条都带着要求的关键词', async () => {
  const { sendToHook } = await import('@/lib/bots/owner-notice');
  const real = globalThis.fetch;
  const got: string[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    got.push(JSON.parse(String(init.body)).text.content);
    return Response.json({ errcode: 0 });
  });
  try {
    expect(await sendToHook({ name: '小助手' }, 'https://oapi.dingtalk.com/robot/send?access_token=x', '早'.repeat(7990))).toEqual({ success: true });
  } finally {
    vi.stubGlobal('fetch', real);
  }
  expect(got).toHaveLength(2);
  expect(got.every((x) => x.includes('机器人'))).toBe(true);
  expect(got.join('').split('早')).toHaveLength(7991);
});

it('补发时机器人正好停着，恢复以后还能再补', async () => {
  const id = await create();
  await minute(NINE + 2 * 3600_000);
  const notifyTo = { type: 'private' as const, id: OWNER, name: '我' };
  at(NINE + 2 * 3600_000 + 5000);
  expect((await retry(req(), on(id))).status).toBe(200);
  await saveBotSettings('tg', { ...defaults, notifyTo, paused: true });
  await flush();
  expect(toOthers()).toEqual([]);
  await saveBotSettings('tg', { ...defaults, notifyTo });
  at(NINE + 2 * 3600_000 + 10_000);
  expect((await retry(req(), on(id))).status).toBe(200);
  await flush();
  expect(toOthers()).toHaveLength(1);
});

it('能带图片和按钮：飞书的群只收文字，打开网页的按钮写成网址；没填好的不保存', async () => {
  const image = `${'a'.repeat(32)}.jpg`;
  const extras = { image, buttons: [{ text: '报名', url: 'https://a.test/x' }, { text: '营业时间' }] };
  const id = await create({ message: { targets: [group('1'), { type: 'hook', name: '值班群', address: FEISHU }], text: '早上好', extras } });
  const [job] = await data.listJobsForUser('alice');
  expect(job.steps[0].config).toMatchObject({ content: '早上好', ...extras });
  const listed = async () => (await (await tasks.GET()).json()).tasks[0].message;
  expect(await listed()).toMatchObject({ text: '早上好', extras });
  expect(await minute(NINE)).toMatchObject({ queued: 1, pipelines: 0 });
  expect(bodies.find((x) => x.photo)).toMatchObject({ chat_id: '1', photo: `https://bot.test/api/reply-images/${image}`, caption: '早上好', reply_markup: { inline_keyboard: expect.anything() } });
  expect(sent.find((x) => x.to === 'feishu')!.text).toBe('早上好\n报名 https://a.test/x');
  expect(await outcomes(id)).toEqual(['ok']);

  const change = (message: object) => one.PATCH(req({ message: { targets: [group('1')], text: '早', ...message } }, 'PATCH'), on(id));
  expect((await change({ extras: { buttons: [{ text: '报名', url: 'javascript:alert(1)' }] } })).status).toBe(400);
  expect((await change({})).status).toBe(200);
  expect(await listed()).toEqual({ text: '早', targets: [group('1')] });
});

it('改成了模板的，由流程照原样发', async () => {
  const id = await create();
  const [job] = await data.listJobsForUser('alice');
  await data.saveJob({ ...job, steps: job.steps.map((s) => ({ ...s, config: { ...s.config, messageType: 'template', template: '早上好' } })) });
  expect(await minute(NINE)).toMatchObject({ queued: 0, pipelines: 1 });
  expect(toOthers()).toHaveLength(1);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('群机器人说收到了却没说完，不再发第二遍', async () => {
  const id = await create({ message: { targets: [{ type: 'hook', name: '值班群', address: FEISHU }], text: '早' } });
  respond = (to) => (to === 'feishu' ? cut : ok);
  let calls = 0;
  const before = respond;
  respond = (to, text) => (to === 'feishu' && calls++, before(to, text));
  for (let i = 0; i < 4; i++) await minute(NINE + i * MINUTE);
  expect(calls).toBe(1);
  expect(await outcomes(id)).toEqual(['unsure']);
});

it('发给企业微信的长内容按字节分开', async () => {
  const { hookParts } = await import('@/lib/bots/owner-notice');
  const text = '今天的事情很多。'.repeat(300);
  const parts = hookParts('wecom', text);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every((x) => Buffer.byteLength(x) <= 2048)).toBe(true);
  expect(parts.join('').replace(/\s/g, '')).toBe(text);
});

it('每分钟的次数用完了，等下一分钟再发', async () => {
  const limits = await import('@/lib/security/rate-limit');
  const id = await create();
  const spy = vi.spyOn(limits, 'allowBotAction').mockResolvedValue(false);
  await minute(NINE);
  expect(toOthers()).toEqual([]);
  expect(await outcomes(id)).toEqual(['running']);
  spy.mockRestore();
  await minute(NINE + MINUTE);
  expect(toOthers()).toHaveLength(1);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('流程还没轮到就停了，下一分钟还会运行', async () => {
  await create();
  const [job] = await data.listJobsForUser('alice');
  await data.saveJob({ ...job, id: 'mine2', steps: job.steps.map((s) => ({ ...s, id: 'mine2-step' })) });
  const id = await create({ message: undefined, jobId: 'mine2', name: '日报' });
  await db.execute('DELETE FROM scheduled_tasks WHERE id <> ?', [id]);
  at(NINE);
  await tick(new NextRequest('http://t/tick', { method: 'POST', headers: { 'x-cron-tick-secret': 'cron' } }));
  later.length = 0;
  await minute(NINE + MINUTE);
  expect(toOthers()).toHaveLength(1);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('旧的排队记录会清掉，还没结束的留着', async () => {
  const { purgeOutgoing } = await import('@/lib/notices/outbox');
  const id = await create();
  await minute(NINE);
  await purgeOutgoing(NINE + 6 * 24 * 3600_000);
  expect(await db.query('SELECT id FROM outgoing')).toHaveLength(1);
  await purgeOutgoing(NINE + 8 * 24 * 3600_000);
  expect(await db.query('SELECT id FROM outgoing')).toEqual([]);
  expect(await outcomes(id)).toEqual(['ok']);
});

it('各平台的说法归到同一种原因', async () => {
  const { troubleOf, waitOf } = await import('@/lib/notices/send-errors');
  const cases: [string, string][] = [
    ['Too Many Requests: retry after 35', 'limited'],
    ['Error: Discord API error: 429 {"message": "You are being rate limited.", "retry_after": 64.57}', 'limited'],
    ['LINE API error: 429 {"message":"You have reached your monthly limit."}', 'usedUp'],
    ['QQ 群里一分钟能主动发的条数用完了，排队的也满了 (rate limit)', 'limited'],
    ['Error: Discord API error: 403 {"message": "Missing Access", "code": 50001}', 'blocked'],
    ['Error: Discord API error: 502 bad', 'unknown'],
    ['Error: Discord API error: 503 busy', 'failed'],
    ['Error: 连不上平台 (ECONNREFUSED)', 'failed'],
    ['45009 reach max api daily quota limit', 'limited'],
  ];
  for (const [error, trouble] of cases) expect(troubleOf(error), error).toBe(trouble);
  expect(waitOf(cases[1][0])).toBe(64_570);
});

it('定时消息：退订的人不发，列表不说能补；补发又没成时照实写谁没收到', async () => {
  const { describeRuns } = await import('@/lib/notices/results');
  const { getsAutomatic } = await import('@/lib/notices/opt-outs');
  const { resendable } = await import('@/lib/notices/outbox');
  const last = async (id: string) => (await describeRuns(await data.listLatestTaskRuns('alice'))).get(id);
  const person = { type: 'private', id: '3', name: '小明' };
  const id = await create({ message: { targets: [group('1'), group('2'), person], text: '早上好' } });
  // 还没发过，也认得出他在收件人里
  expect([await getsAutomatic('tg', '3'), await getsAutomatic('tg', '1'), await getsAutomatic('tg', '4')]).toEqual([true, false, false]);
  await db.execute('INSERT INTO broadcast_optouts (bot_id, peer_id, created_at) VALUES (?, ?, ?)', ['tg', '3', 1]);
  try {
    expect((await tryOut(req({ botId: 'tg', text: 'x', to: person }))).status).toBe(409);
    respond = (to) => (to === '2' ? refuse('Forbidden: bot was kicked from the group chat') : ok);
    await minute(NINE);
    expect(toOthers().map((x) => x.to)).toEqual(['1']);
    expect(await last(id)).toMatchObject({ outcome: 'partial', missed: ['群2'] });
    at(NINE + 5 * MINUTE);
    await retry(req(), on(id));
    await flush();
    expect(await last(id)).toMatchObject({ outcome: 'partial', missed: ['群2'] });
    respond = () => ok;
    at(NINE + 10 * MINUTE);
    await retry(req(), on(id));
    await flush();
    expect(await last(id)).toMatchObject({ outcome: 'ok' });

    // 主人改成流程的也不发给他，别人照发
    const { skippingOptedOut } = await import('@/lib/notices/opt-outs');
    const { TelegramBot } = await import('@/adapters/telegram/bot');
    const { withHistory } = await import('@/lib/chat/record-history');
    await db.execute('DELETE FROM messages');
    const bot = withHistory(skippingOptedOut(new TelegramBot(config('tg', 'telegram'))));
    sent = [];
    for (const userId of ['3', '5']) expect(await bot.sendMessage({ type: 'private', userId }, [{ type: 'text', data: { text: 'x' } }])).toMatchObject({ success: true });
    expect(sent.map((x) => x.to)).toEqual(['5']);
    // 没发的不写进聊天记录
    expect((await db.query<{ peer_id: string }>('SELECT peer_id FROM messages')).map((x) => x.peer_id)).toEqual(['5']);

    const alone = await create({ message: { targets: [person], text: '晚上好' } }, NINE + 11 * MINUTE);
    sent = [];
    await minute(NINE + 24 * 60 * MINUTE);
    expect(sent.map((x) => x.to)).toEqual(['1', '2']);
    expect(await last(alone)).toMatchObject({ outcome: 'skipped', error: 'optedOut' });
    expect((await resendable('schedule', ['tg'])).has(alone)).toBe(false);
  } finally {
    await db.execute('DELETE FROM broadcast_optouts');
  }
});
