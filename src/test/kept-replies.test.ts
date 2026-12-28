import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig } from '@/types';

/** 公众号不能主动发消息时，主人的回复先存下，对方下次说话时带上 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-kept-'));
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: () => {} }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

let errcode = 48001;
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let send: typeof import('@/app/api/chat/send/route').POST;
let messages: typeof import('@/app/api/chat/messages/route').GET;
let setPause: typeof import('@/app/api/chat/pause/route').PUT;
let db: typeof import('@/lib/data-layer').db;
let late: typeof import('@/lib/runtime/wechat-mp-late');

let openid = '';
let user = 0;
let msgId = 0;
const say = async (content: string) => {
  const [timestamp, nonce] = ['1', '2'];
  const signature = createHash('sha1').update(['t', timestamp, nonce].sort().join('')).digest('hex');
  const res = await webhook(
    new NextRequest(`http://x/api/webhook/wechat_mp/mp?signature=${signature}&timestamp=${timestamp}&nonce=${nonce}`, {
      method: 'POST',
      body: `<xml><ToUserName>gh</ToUserName><FromUserName>${openid}</FromUserName><CreateTime>1</CreateTime><MsgType>text</MsgType><Content>${content}</Content><MsgId>${++msgId}</MsgId></xml>`,
    }),
    { params: Promise.resolve({ platform: 'wechat_mp', bot_id: 'mp' }) },
  );
  return /<Content><!\[CDATA\[([\s\S]*?)\]\]>/.exec(await res.text())?.[1] ?? null;
};
const answer = async (text: string) => {
  const res = await send(
    new NextRequest('http://x/api/chat/send', { method: 'POST', body: JSON.stringify({ platform: 'wechat_mp', bot_id: 'mp', peer_id: openid, peer_type: 'contact', text }) }),
  );
  return { status: res.status, body: await res.json() };
};
const pause = (paused: boolean) =>
  setPause(new NextRequest('http://x/api/chat/pause', { method: 'PUT', body: JSON.stringify({ bot_id: 'mp', peer_id: openid, peer_type: 'contact', paused }) }));
const list = async () => {
  const res = await messages(new NextRequest(`http://x/api/chat/messages?platform=wechat_mp&bot_id=mp&peer_id=${openid}&peer_type=contact`));
  return ((await res.json()).messages as { text: string; delivery?: string }[]).map((m) => [m.text, m.delivery]);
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
  await db.execute(
    "INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')",
  );
  const data = await import('@/lib/persistence/data');
  const config = { appId: 'a', appSecret: 's', token: 't' };
  await data.saveBot({ id: 'mp', platform: 'wechat_mp', name: 'mp', enabled: true, ownerId: 'alice', config, createdAt: 1, updatedAt: 1 } as BotConfig);
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  send = (await import('@/app/api/chat/send/route')).POST;
  messages = (await import('@/app/api/chat/messages/route')).GET;
  setPause = (await import('@/app/api/chat/pause/route')).PUT;
  late = await import('@/lib/runtime/wechat-mp-late');
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(String(url).includes('cgi-bin/stable_token') ? { access_token: 'T', expires_in: 7200 } : { errcode, errmsg: 'x' }),
  );
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  openid = `o${++user}`;
  errcode = 48001;
});

it('存下，对方下次说话时按顺序带上，只带一次', async () => {
  await say('在吗');
  const { status, body } = await answer('明天发货');
  expect(status).toBe(200);
  expect(body.message.delivery).toBe('waiting');
  await answer('单号稍后给你');
  expect(await list()).toContainEqual(['明天发货', 'waiting']);
  expect(await say('有结果了吗')).toBe('明天发货\n单号稍后给你');
  expect(await list()).toContainEqual(['明天发货', 'sent']);
  expect(await say('谢谢')).toBeNull();
});

it('同时来两条消息时只带一次', async () => {
  await answer('好了');
  const got = await Promise.all([say('一'), say('二')]);
  expect(got.filter(Boolean)).toEqual(['好了']);
});

it('别人说话时不会带上', async () => {
  await answer('给第一个人');
  openid = `o${++user}`;
  expect(await say('你好')).toBeNull();
});

it('密钥填错这类问题照常报错，不存', async () => {
  errcode = 40125;
  expect((await answer('发不了')).status).toBe(502);
  expect(await list()).toEqual([]);
});

it('能直接发出时不标状态', async () => {
  errcode = 0;
  expect((await answer('你好')).body.message.delivery).toBeUndefined();
  expect(await list()).toEqual([['你好', undefined]]);
});

it('超过 7 天不再带上，标成没送到', async () => {
  await answer('太晚了');
  await db.execute('UPDATE messages SET created_at = ? WHERE peer_id = ?', [new Date(Date.now() - 8 * 86_400_000).toISOString(), openid]);
  expect(await list()).toEqual([['太晚了', 'lost']]);
  expect(await say('在吗')).toBeNull();
});

it('主人接手时，对方说“好”也会记进会话', async () => {
  await pause(true);
  await late.saveLate('mp', openid, 'AI 没发完的');
  expect(await say('好')).toBe('AI 没发完的');
  expect(await list()).toContainEqual(['好', undefined]);
});

it('处理出错时放回去，下次再带', async () => {
  await answer('别丢了');
  const flows = await import('@/lib/webhook/process-webhook-flows');
  const failing = vi.spyOn(flows, 'runWebhookFlowPipeline').mockRejectedValueOnce(new Error('boom'));
  await say('一').catch(() => null);
  failing.mockRestore();
  expect(await list()).toContainEqual(['别丢了', 'waiting']);
  expect(await say('二')).toBe('别丢了');
});

it('太长时分几次带上，不漏也不重复', async () => {
  const long = Array.from({ length: 130 }, (_, i) => `第 ${i} 行，这是一段比较长的说明`).join('\n');
  await answer(long);
  const got: string[] = [];
  for (let i = 0; i < 9; i++) {
    const text = await say('1');
    if (!text) break;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    got.push(text.replace(/\n\n（内容较长.*$/, ''));
  }
  expect(got.length).toBeGreaterThan(1);
  expect(got.join('\n')).toBe(long);
});

it('发到一半才被拒绝时，只存没发出的部分', async () => {
  const first = '前'.repeat(600);
  const second = '后'.repeat(600);
  let sends = 0;
  const fetchWas = fetch;
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(String(url).includes('cgi-bin/stable_token') ? { access_token: 'T', expires_in: 7200 } : { errcode: ++sends > 1 ? 45047 : 0, errmsg: 'x' }),
  );
  await answer(`${first}\n${second}`);
  vi.stubGlobal('fetch', fetchWas);
  // 接口从新到旧返回
  expect(await list()).toEqual([[second, 'waiting'], [first, undefined]]);
  expect(await say('在吗')).toBe(second);
});

it('放回去的长回复不会重复带上', async () => {
  await answer('长'.repeat(1000));
  const flows = await import('@/lib/webhook/process-webhook-flows');
  const failing = vi.spyOn(flows, 'runWebhookFlowPipeline').mockRejectedValueOnce(new Error('boom'));
  await say('你好').catch(() => null);
  failing.mockRestore();
  const got = [await say('一'), await say('二'), await say('三')].join('');
  expect(got.match(/长/g)?.length).toBe(1000 + 1); // 提示语里也有一个“长”
});

it('同一个人在另一个机器人那里说话，不会带上这边的回复', async () => {
  await answer('这边的回复');
  const { takeKeptReplies } = await import('@/lib/chat/kept-replies');
  expect((await takeKeptReplies('other', openid, 1898)).taken).toEqual([]);
  expect(await say('在吗')).toBe('这边的回复');
});

it('没有请对方回复「1」时，对方说「1」照常处理', async () => {
  await answer('好了');
  await pause(false);
  const flows = await import('@/lib/webhook/process-webhook-flows');
  const run = vi.spyOn(flows, 'runWebhookFlowPipeline');
  expect(await say('1')).toBe('好了');
  expect(run).toHaveBeenCalledOnce();
  run.mockRestore();
});

it('话说完就响应，不等统计写完', async () => {
  await answer('好了');
  const execute = db.execute.bind(db);
  let release = () => {};
  const slow = new Promise<void>((resolve) => (release = resolve));
  const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
    if (sql.includes('INTO bot_message_stats')) await slow;
    return execute(sql, args);
  });
  expect(await say('在吗')).toBe('好了');
  release();
  spy.mockRestore();
});
