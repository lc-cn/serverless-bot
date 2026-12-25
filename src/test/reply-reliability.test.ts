import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES } from '@/types/auth';
import type { BotConfig, BotEvent, Message } from '@/types';

/** 平台限流、模型临时出错、凭证失效、连发几条时，对方仍能收到该有的回答 */

// 合并连发消息要真的等一会儿
vi.setConfig({ testTimeout: 20_000 });

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-reliability-'));
const safeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: SYSTEM_ROLES.MEMBER.permissions } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));
// 路由先响应、在后台继续处理的部分
const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => Promise<unknown>)) => background.push(typeof work === 'function' ? work() : work),
}));
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));

type Call = { url: string; body: any; signal: boolean };
let calls: Call[] = [];
let respond: (url: string) => object | Response;
let asked: { role: string; content: string }[][] = [];
let webhook: typeof import('@/app/api/webhook/[platform]/[bot_id]/route').POST;
let addReply: typeof import('@/app/api/bots/[bot_id]/replies/route').POST;
// 数据库在第一次引入时按环境变量建立，所以都在 beforeAll 里引入
let DiscordBot: typeof import('@/adapters/discord/bot').DiscordBot;
let QQBot: typeof import('@/adapters/qq/bot').QQBot;
let WechatMpBot: typeof import('@/adapters/wechat-mp/bot').WechatMpBot;
let stats: () => Promise<{ received: number; replied: number; ai: number }>;
let lastLog: () => Promise<any>;

const config = (platform: string, cfg: object) =>
  ({ id: platform, platform, name: platform, enabled: true, ownerId: 'alice', config: cfg, createdAt: 1, updatedAt: 1 }) as BotConfig;
const text = (value: string): Message => [{ type: 'text', data: { text: value } }];
const sent = () => calls.filter((c) => c.url.includes('sendMessage')).map((c) => c.body.text);
const ok = { ok: true, result: { message_id: 1 } };

let id = 1000;
let chat = 1;
/** 送达一条消息，平台收到响应就返回 */
const deliver = async (message: object, updateId = ++id, chatType = 'private') => {
  const res = await webhook(
    new NextRequest('http://x/api/webhook/telegram/telegram', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: updateId,
        message: { message_id: updateId, date: 1, chat: { id: chat, type: chatType }, from: { id: chat, first_name: 'C' }, ...message },
      }),
    }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'telegram' }) },
  );
  expect(res.status).toBe(200);
};
const settled = async () => {
  while (background.length) await background.shift();
};
/** 送达并等它处理完 */
const say = async (...args: Parameters<typeof deliver>) => {
  await deliver(...args);
  await settled();
};
const setReply = async (body: object) => {
  const res = await addReply(new NextRequest('http://t/api', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ bot_id: 'telegram' }),
  });
  expect(JSON.stringify(await res.json())).not.toContain("error");
  expect(res.status).toBe(200);
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  await runSqliteMigrations(db);
  await db.execute(
    "INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')",
  );
  const data = await import('@/lib/persistence/data');
  await data.saveBot(config('telegram', { accessToken: '9:t', secret: 's' }));
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  addReply = (await import('@/app/api/bots/[bot_id]/replies/route')).POST;
  ({ DiscordBot } = await import('@/adapters/discord/bot'));
  ({ QQBot } = await import('@/adapters/qq/bot'));
  ({ WechatMpBot } = await import('@/adapters/wechat-mp/bot'));
  const { getBotStats } = await import('@/lib/bots/bot-stats');
  stats = async () => {
    const { slots } = await getBotStats('telegram', 0);
    const sum = (k: 'received' | 'replied' | 'ai') => slots.reduce((n, s) => n + s[k], 0);
    return { received: sum('received'), replied: sum('replied'), ai: sum('ai') };
  };
  const { getEventLogs } = await import('@/lib/kv/kv-logs');
  lastLog = async () => (await getEventLogs('telegram', 'telegram', 10)) as any;
  answer();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null, signal: Boolean(init.signal) });
    const result = respond(url);
    return result instanceof Response ? result : Response.json(result);
  });
  respond = () => ok;
  await setReply({ words: ['价格'], reply: { kind: 'text', texts: ['99 元'] } });
  await setReply({
    reply: {
      kind: 'ai',
      prompt: '你是客服',
      connection: { vendorKind: 'openai', vendorName: 'O', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' },
    },
  });
});

function answer(reply = (last: string) => `答:${last}`) {
  safeFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body));
    asked.push(messages);
    return Response.json({ choices: [{ message: { content: reply(messages.at(-1).content) } }] });
  });
}

beforeEach(() => {
  calls = [];
  asked = [];
  chat++;
  respond = () => ok;
  safeFetch.mockReset();
  answer();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('Telegram 说发得太快时，等一会儿重发，不道歉', async () => {
  let n = 0;
  respond = () =>
    n++ === 0 ? Response.json({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 0.05 } }, { status: 429 }) : ok;
  await say({ text: '要退款' });
  expect(sent()).toEqual(['答:要退款', '答:要退款']);
});

it('平台要求等太久时不等', async () => {
  respond = () => Response.json({ retry_after: 600 }, { status: 429 });
  const result = await new DiscordBot(config('discord', { token: 't' })).sendMessage({ type: 'group', groupId: '1' }, text('a'));
  expect(result.success).toBe(false);
  expect(calls).toHaveLength(1);
});

it('Discord 限流时按要求重发', async () => {
  let n = 0;
  respond = () => (n++ === 0 ? Response.json({ retry_after: 0.05 }, { status: 429 }) : { id: 'm' });
  const result = await new DiscordBot(config('discord', { token: 't' })).sendMessage({ type: 'group', groupId: '1' }, text('a'));
  expect(result).toEqual({ success: true, messageId: 'm' });
  expect(calls.every((c) => c.signal)).toBe(true);
});

it('模型临时出错再试一次；密钥不对时不试', async () => {
  safeFetch.mockImplementationOnce(async () => Response.json({ error: { message: 'busy' } }, { status: 503 }));
  await say({ text: '几点开门' });
  expect(sent()).toEqual(['答:几点开门']);

  safeFetch.mockReset();
  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'bad key' } }, { status: 401 }));
  await say({ text: '在吗' });
  expect(safeFetch).toHaveBeenCalledTimes(1);
});

it('连发几条合成一次回答，前面的话也看得到', async () => {
  const before = await stats();
  await Promise.all([say({ text: '我想订房' }), pause(200).then(() => say({ text: '两个人' })), pause(400).then(() => say({ text: '明天' }))]);
  expect(sent()).toEqual(['答:明天']);
  expect(asked).toHaveLength(1);
  expect(asked[0].filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['我想订房', '两个人', '明天']);
  const after = await stats();
  expect([after.received - before.received, after.replied - before.replied, after.ai - before.ai]).toEqual([3, 1, 1]);
  const logs = await lastLog();
  expect(logs.filter((l: any) => l.summary.handledBy === 'merged').map((l: any) => l.summary.text).sort()).toEqual(['两个人', '我想订房'].sort());
});

it('后一条由关键词规则回复时，前一条仍由 AI 回答；不同的人互不影响', async () => {
  await Promise.all([say({ text: '我想订房' }), pause(200).then(() => say({ text: '价格' }))]);
  expect(sent().sort()).toEqual(['99 元', '答:我想订房'].sort());

  calls = [];
  const first = say({ text: '甲' });
  chat++;
  await Promise.all([first, say({ text: '乙' })]);
  expect(sent().sort()).toEqual(['答:甲', '答:乙'].sort());
});

it('有图片或语音时告诉模型看不到，不影响普通消息', async () => {
  const told = () => asked.at(-1)!.some((m) => m.role === 'system' && m.content.includes('你看不到里面的内容'));
  await say({ photo: [{ file_id: 'F', file_unique_id: 'u', width: 1, height: 1 }], caption: '这个多少钱' });
  expect(told()).toBe(true);
  await say({ voice: { file_id: 'V', duration: 3 } });
  expect(told()).toBe(true);
  await say({ text: '好的，谢谢' });
  expect(told()).toBe(false);
});

it('先发图、紧接着问一句时，也知道有图', async () => {
  await Promise.all([
    say({ photo: [{ file_id: 'F', file_unique_id: 'u', width: 1, height: 1 }] }),
    pause(200).then(() => say({ text: '这个多少钱' })),
  ]);
  expect(asked).toHaveLength(1);
  expect(asked[0].some((m) => m.role === 'system' && m.content.includes('你看不到里面的内容'))).toBe(true);
});

it('QQ 长回答拆开发，不超过 3 段', async () => {
  respond = (url) => (url.includes('getAppAccessToken') ? { access_token: 'a', expires_in: 7200 } : { id: 'x' });
  const bot = new QQBot(config('qq', { appId: '1', appSecret: 's' }));
  const event = {
    type: 'message', subType: 'private', platform: 'qq', botId: 'qq', id: 'e', messageId: 'M', timestamp: Date.now(), content: [], rawContent: '',
    sender: { userId: 'U', role: 'normal' }, raw: { t: 'C2C_MESSAGE_CREATE', d: { id: 'M', author: { user_openid: 'U' } } },
  } as unknown as BotEvent;
  const lengths = () => calls.filter((c) => c.url.endsWith('/messages')).map((c) => c.body.content.length);
  await bot.reply(event, text('字'.repeat(4500)));
  expect(lengths()).toEqual([2000, 2000, 500]);
  calls = [];
  await bot.reply(event, text('字'.repeat(20_000)));
  expect(lengths().length).toBeLessThanOrEqual(3);
  expect(lengths().reduce((a, b) => a + b)).toBe(20_000);
  expect(calls.every((c) => c.signal)).toBe(true);
});

it('公众号凭证失效时重新获取，只重试一次', async () => {
  let tokens = 0;
  let stale = (url: string) => url.endsWith('=T1');
  respond = (url) =>
    url.includes('cgi-bin/token')
      ? { access_token: `T${++tokens}`, expires_in: 7200 }
      : stale(url)
        ? { errcode: 40001, errmsg: 'invalid credential' }
        : { errcode: 0 };
  const bot = new WechatMpBot(config('wechat_mp', { appId: 'a', appSecret: 's' }));
  const send = () => bot.sendMessage({ type: 'private', userId: 'o' }, text('hi'));
  expect(await send()).toEqual({ success: true });
  expect(tokens).toBe(2);
  stale = () => true;
  expect(await send()).toEqual({ success: false, error: 'invalid credential' });
  expect(tokens).toBe(3);
});

it('公众号随响应回复时不等后面的消息，模型出错也不再试', async () => {
  const { wechatMpPassiveReplyStorage } = await import('@/lib/runtime/wechat-mp-passive-context');
  safeFetch.mockImplementation(async () => Response.json({ error: { message: 'busy' } }, { status: 503 }));
  const started = Date.now();
  await wechatMpPassiveReplyStorage.run(
    { inboundFields: {}, token: '', appId: '', encodingAESKey: '', encrypted: false, open: true },
    () => say({ text: '在吗' }),
  );
  expect(Date.now() - started).toBeLessThan(900);
  expect(safeFetch).toHaveBeenCalledTimes(1);
});

it('Telegram 等上一条响应后才送下一条，连发的几条仍合成一次回答', async () => {
  for (const t of ['我想订房', '两个人', '明天']) await deliver({ text: t });
  await settled();
  expect(sent()).toEqual(['答:明天']);
});

it('旧消息迟到或重发时，不会顶掉新消息', async () => {
  const [old, fresh] = [++id, ++id];
  await Promise.all([say({ text: '新问题' }, fresh), pause(300).then(() => say({ text: '旧问题' }, old))]);
  expect(sent().sort()).toEqual(['答:新问题', '答:旧问题'].sort());
});

it('群里别人发的图，不算在提问的人头上', async () => {
  const { hasUnseenMedia } = await import('@/core/flow/step-handlers/llm-agent');
  const event = (subType: string) =>
    ({ type: 'message', subType, content: [{ type: 'text', data: { text: '几点开门' } }], rawContent: '几点开门' }) as any;
  const history = [{ role: 'user' as const, content: '[图片]' }];
  expect(hasUnseenMedia(event('group'), history)).toBe(false);
  expect(hasUnseenMedia(event('private'), history)).toBe(true);
});

it('连接断开时再试；内置模型可能已计费时不试', async () => {
  const { executeLlmWithFallback } = await import('@/llm/executor');
  const { isManagedCallNotBilled } = await import('@/lib/billing/managed-chat');
  const dropped = new TypeError('fetch failed', { cause: new Error('other side closed') });
  const attempts = async (error: Error, notBilled?: (e: unknown) => boolean) => {
    const chat = vi.fn(async () => Promise.reject(error));
    await executeLlmWithFallback([{ label: 'm', vendorKind: 'x', request: {} as any, chat, notBilled }], {
      retries: 1, retryDelayMs: 1, onlyRefused: true,
    }).catch(() => undefined);
    return chat.mock.calls.length;
  };
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
  const wrap = (cause: Error) => new Error('内置 AI 暂时不可用', { cause });
  expect(await attempts(dropped)).toBe(2);
  expect(await attempts(wrap(dropped), isManagedCallNotBilled)).toBe(1);
  expect(await attempts(wrap(refused), isManagedCallNotBilled)).toBe(2);
});
