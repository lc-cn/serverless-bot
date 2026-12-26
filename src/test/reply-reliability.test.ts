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
let pipeline: typeof import('@/lib/webhook/process-webhook-flows').runWebhookFlowPipeline;
let cacheDirectory: typeof import('@/lib/webhook/process-webhook-flows').cacheWebhookChatDirectory;
let stats: () => Promise<{ received: number; replied: number; ai: number }>;
let lastLog: () => Promise<any>;

const config = (platform: string, cfg: object) =>
  ({ id: platform, platform, name: platform, enabled: true, ownerId: 'alice', config: cfg, createdAt: 1, updatedAt: 1 }) as BotConfig;
const text = (value: string): Message => [{ type: 'text', data: { text: value } }];
const sent = () => calls.filter((c) => c.url.includes('sendMessage')).map((c) => c.body.text);
const ok = { ok: true, result: { message_id: 1 } };

let id = 1000;
let chat = 1;
const say = async (message: object) => {
  id++;
  const res = await webhook(
    new NextRequest('http://x/api/webhook/telegram/telegram', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: id,
        message: { message_id: id, date: 1, chat: { id: chat, type: 'private' }, from: { id: chat, first_name: 'C' }, ...message },
      }),
    }),
    { params: Promise.resolve({ platform: 'telegram', bot_id: 'telegram' }) },
  );
  expect(res.status).toBe(200);
};
/** 和 say 一样走完整流程，只是从 QQ 发来。QQ 会同时送来连发的几条 */
const sayQQ = async (value: string, { at = 1000, image = false } = {}) => {
  id++;
  const user = String(chat);
  const segments: Message = [...(value ? text(value) : []), ...(image ? [{ type: 'image', data: { url: 'https://img.test/a.png' } } as const] : [])];
  const event = {
    type: 'message', subType: 'private', platform: 'qq', botId: 'qq', id: `C2C_MESSAGE_CREATE:ROBOT1.0_${id}`, messageId: `ROBOT1.0_${id}`,
    timestamp: at, content: segments, rawContent: value || '[图片]', sender: { userId: user, nickname: 'C', role: 'normal' },
    raw: { t: 'C2C_MESSAGE_CREATE', d: { id: `ROBOT1.0_${id}`, author: { user_openid: user } } },
  } as unknown as BotEvent;
  await cacheDirectory({ platform: 'qq', botId: 'qq', event });
  await pipeline({ platform: 'qq', botId: 'qq', event, bot: new QQBot(config('qq', { appId: '1', appSecret: 's' })), traceId: 't' });
};
/** msg_type 6 是“正在输入” */
const sentQQ = () => calls.filter((c) => c.url.endsWith('/messages') && c.body.msg_type !== 6).map((c) => c.body.content);
const setReply = async (botId: string, body: object) => {
  const res = await addReply(new NextRequest('http://t/api', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ bot_id: botId }),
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
  await data.saveBot(config('qq', { appId: '1', appSecret: 's' }));
  webhook = (await import('@/app/api/webhook/[platform]/[bot_id]/route')).POST;
  addReply = (await import('@/app/api/bots/[bot_id]/replies/route')).POST;
  ({ runWebhookFlowPipeline: pipeline, cacheWebhookChatDirectory: cacheDirectory } = await import('@/lib/webhook/process-webhook-flows'));
  ({ DiscordBot } = await import('@/adapters/discord/bot'));
  ({ QQBot } = await import('@/adapters/qq/bot'));
  ({ WechatMpBot } = await import('@/adapters/wechat-mp/bot'));
  const { getBotStats } = await import('@/lib/bots/bot-stats');
  stats = async () => {
    const { slots } = await getBotStats('qq', 0);
    const sum = (k: 'received' | 'replied' | 'ai') => slots.reduce((n, s) => n + s[k], 0);
    return { received: sum('received'), replied: sum('replied'), ai: sum('ai') };
  };
  const { getEventLogs } = await import('@/lib/kv/kv-logs');
  lastLog = async () => (await getEventLogs('qq', 'qq', 10)) as any;
  answer();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null, signal: Boolean(init.signal) });
    const result = respond(url);
    return result instanceof Response ? result : Response.json(result);
  });
  respond = () => ok;
  for (const bot of ['telegram', 'qq']) {
    await setReply(bot, { words: ['价格'], reply: { kind: 'text', texts: ['99 元'] } });
    await setReply(bot, {
      reply: {
        kind: 'ai',
        prompt: '你是客服',
        connection: { vendorKind: 'openai', vendorName: 'O', apiBaseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' },
      },
    });
  }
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
  respond = (url) => (url.includes('getAppAccessToken') ? { access_token: 'a', expires_in: 7200 } : ok);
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
  respond = (url) =>
    url.includes('sendMessage') && n++ === 0 ? Response.json({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 0.05 } }, { status: 429 }) : ok;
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
  await Promise.all([sayQQ('我想订房'), pause(200).then(() => sayQQ('两个人')), pause(400).then(() => sayQQ('明天'))]);
  expect(sentQQ()).toEqual(['答:明天']);
  expect(asked).toHaveLength(1);
  expect(asked[0].filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['我想订房', '两个人', '明天']);
  const after = await stats();
  // 三句合在一起答，都算答了
  expect([after.received - before.received, after.replied - before.replied, after.ai - before.ai]).toEqual([3, 3, 1]);
  const logs = await lastLog();
  expect(logs.filter((l: any) => l.summary.handledBy === 'merged').map((l: any) => l.summary.text).sort()).toEqual(['两个人', '我想订房'].sort());
});

it('后一条由关键词规则回复时，前一条仍由 AI 回答；不同的人互不影响', async () => {
  await Promise.all([sayQQ('我想订房'), pause(200).then(() => sayQQ('价格'))]);
  expect(sentQQ().sort()).toEqual(['99 元', '答:我想订房'].sort());

  calls = [];
  const first = sayQQ('甲');
  chat++;
  await Promise.all([first, sayQQ('乙')]);
  expect(sentQQ().sort()).toEqual(['答:甲', '答:乙'].sort());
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
    sayQQ('', { image: true }),
    pause(200).then(() => sayQQ('这个多少钱')),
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
    url.includes('cgi-bin/stable_token')
      ? { access_token: `T${++tokens}`, expires_in: 7200 }
      : stale(url)
        ? { errcode: 40001, errmsg: 'invalid credential' }
        : { errcode: 0 };
  const bot = new WechatMpBot(config('wechat_mp', { appId: 'a', appSecret: 's' }));
  const send = () => bot.sendMessage({ type: 'private', userId: 'o' }, text('hi'));
  expect(await send()).toEqual({ success: true });
  expect(tokens).toBe(2);
  stale = () => true;
  expect(await send()).toEqual({ success: false, error: expect.stringContaining('invalid credential') });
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

it('Telegram 一条一条送来，不用等后面的消息', async () => {
  const started = Date.now();
  await say({ text: '在吗' });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(sent()).toEqual(['答:在吗']);
});

it('旧消息迟到或重发时，不会顶掉新消息', async () => {
  await Promise.all([sayQQ('新问题', { at: 5000 }), pause(300).then(() => sayQQ('旧问题', { at: 2000 }))]);
  expect(sentQQ().sort()).toEqual(['答:新问题', '答:旧问题'].sort());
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

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const photo = (caption?: string) => ({
  photo: [
    { file_id: 'SMALL', file_unique_id: 'a', width: 90, height: 60 },
    { file_id: 'MID', file_unique_id: 'b', width: 1280, height: 853 },
    { file_id: 'BIG', file_unique_id: 'c', width: 2560, height: 1706 },
  ],
  ...(caption ? { caption } : {}),
});
const telegramFiles = (body: Buffer = PNG) => (url: string) =>
  url.endsWith('/getFile') ? { ok: true, result: { file_path: 'photos/1.jpg' } } : url.includes('/file/bot') ? new Response(new Uint8Array(body)) : ok;
const imagesOf = (messages: any[]) =>
  messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'image_url').map((c) => c.image_url.url);
const answerImages = () =>
  safeFetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (url.startsWith('https://img.test/')) return new Response(new Uint8Array(PNG));
    const { messages } = JSON.parse(String(init.body));
    asked.push(messages);
    return Response.json({ choices: [{ message: { content: imagesOf(messages).length ? '看到了' : '没有图' } }] });
  });
const dataUrl = `data:image/png;base64,${PNG.toString('base64')}`;
const says = (messages: any[], words: string) => messages.some((m) => m.role === 'system' && m.content.includes(words));

it('Telegram 发来的图片交给模型看，紧接着的问题也看得到', async () => {
  respond = telegramFiles();
  answerImages();
  await say(photo('这个多少钱'));
  expect(calls.find((c) => c.url.endsWith('/getFile'))!.body).toEqual({ file_id: 'MID' });
  expect(imagesOf(asked[0])).toEqual([dataUrl]);
  expect(says(asked[0], '你看不到里面的内容')).toBe(false);
  await say({ text: '有红色的吗' });
  expect(imagesOf(asked[1])).toEqual([dataUrl]);
  expect(says(asked[1], '对方刚才发来的')).toBe(true);
  expect(sent()).toEqual(['看到了', '看到了']);
});

it('QQ 先发图再问，合成一次回答时看得到图', async () => {
  answerImages();
  await Promise.all([sayQQ('', { image: true }), pause(200).then(() => sayQQ('这个多少钱'))]);
  expect(asked).toHaveLength(1);
  expect(imagesOf(asked[0])).toEqual([dataUrl]);
  expect(sentQQ()).toEqual(['看到了']);
});

it('模型看不了图片时，去掉图片再答，并请对方用文字说明', async () => {
  respond = telegramFiles();
  safeFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body));
    asked.push(messages);
    return imagesOf(messages).length
      ? Response.json({ error: { message: 'unknown variant `image_url`, expected `text`' } }, { status: 400 })
      : Response.json({ choices: [{ message: { content: '请用文字说' } }] });
  });
  await say(photo());
  expect(asked).toHaveLength(2);
  expect(says(asked[1], '你看不到里面的内容')).toBe(true);
  expect(sent()).toEqual(['请用文字说']);
  // 之后的普通消息不再提图片的事
  await say({ text: '好的' });
  await say({ text: '谢谢' });
  expect(says(asked.at(-1)!, '你看不到里面的内容')).toBe(false);
});

it('图片太大、不是图片或取不到时照常回答，密钥不进日志', async () => {
  for (const respondWith of [
    telegramFiles(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])),
    telegramFiles(Buffer.from('<html>')),
    (url: string) => (url.includes('/file/bot') ? new Response('no', { status: 404 }) : telegramFiles()(url)),
  ]) {
    chat++;
    respond = respondWith;
    answerImages();
    await say(photo());
    expect(says(asked.at(-1)!, '你看不到里面的内容')).toBe(true);
    expect(sent().at(-1)).toBe('没有图');
  }
  const logged = (['log', 'info', 'debug', 'warn', 'error'] as const).flatMap((m) => vi.mocked(console[m]).mock.calls);
  expect(JSON.stringify(logged)).not.toContain('9:t');
});

const pictures = async (urls: string[], sizes: Record<string, number> = {}) => {
  const lib = await import('@/lib/chat/images');
  safeFetch.mockImplementation(async (url: string) =>
    new Response(new Uint8Array(Buffer.concat([PNG, Buffer.from(url), Buffer.alloc(sizes[url] ?? 0)]))),
  );
  const event = (list: string[]) =>
    ({
      type: 'message', subType: 'private', platform: 'qq', botId: 'qq', id: `p${++id}`, timestamp: 1, sender: { userId: `P${chat}` },
      content: list.map((url) => ({ type: 'image', data: { url } })), rawContent: '[图片]',
    }) as unknown as BotEvent;
  const bot = new QQBot(config('qq', { appId: '1', appSecret: 's' }));
  const load = async (list: string[]) => {
    const { images, release, ...rest } = await lib.loadImages(bot, event(list));
    release();
    return { ...rest, urls: images.map((i) => /https:\/\/i\.test\/\w/.exec(Buffer.from(i.data, 'base64').toString('latin1'))![0]) };
  };
  await Promise.all(urls.map((url) => lib.rememberImages(event([url]))));
  return { lib, bot, event, load };
};
const [A, B, C] = ['a', 'b', 'c'].map((n) => `https://i.test/${n}`);

it('几张图同时到都记得，重复的只记一次；这次发来的排在最后', async () => {
  const { load } = await pictures([A, B, A]);
  expect(await load([])).toEqual({ urls: [B, A], earlier: 2, missed: false });
  // 没有记下这次的图时也要看到
  expect(await load([C])).toEqual({ urls: [B, A, C], earlier: 2, missed: false });
});

it('放不下时先保住最新的图', async () => {
  const { load } = await pictures([A], { [A]: 3 * 1024 * 1024, [B]: 2 * 1024 * 1024 });
  expect(await load([B])).toEqual({ urls: [B], earlier: 0, missed: false });
});

it('这次发来的图取不到时，不拿前面的图充数', async () => {
  const { load } = await pictures([A], { [B]: 5 * 1024 * 1024 });
  expect(await load([B])).toEqual({ urls: [], earlier: 0, missed: true });
});

it('公众号随响应回复时不排队等图片', async () => {
  const { lib, bot, event, load } = await pictures([], { [A]: 3 * 1024 * 1024 });
  const held = [await lib.loadImages(bot, event([A])), await lib.loadImages(bot, event([A]))];
  const { wechatMpPassiveReplyStorage } = await import('@/lib/runtime/wechat-mp-passive-context');
  const started = Date.now();
  const store = { inboundFields: {}, token: '', appId: '', encodingAESKey: '', encrypted: false, open: true };
  expect(await wechatMpPassiveReplyStorage.run(store, () => load([B]))).toEqual({ urls: [], earlier: 0, missed: true });
  expect(Date.now() - started).toBeLessThan(500);
  // 其他人排队，有空位就继续
  const queued = load([B]);
  held.forEach((h) => h.release());
  expect((await queued).urls).toEqual([B]);
});

it('模型服务用别的错误拒绝图片，或额度只够文字时，也去掉图片再答', async () => {
  const { chatWithImages } = await import('@/llm/images');
  const { LlmHttpError } = await import('@/llm/types');
  const { ManagedLlmQuotaError } = await import('@/lib/billing/managed-chat');
  const ask = async (error: Error) => {
    const send = vi.fn(async (messages: any[]) => {
      if (messages.some((m) => m.images)) throw error;
      return { content: 'ok', raw: null };
    });
    await chatWithImages([{ role: 'user', content: 'q', images: [{ mediaType: 'image/png', data: 'QQ==' }] }], { seen: '', unseen: 'n' }, send).catch(() => undefined);
    return send.mock.calls.length;
  };
  for (const status of [400, 403, 500, 501]) expect(await ask(new LlmHttpError(status, 'x'))).toBe(2);
  for (const status of [401, 429, 503]) expect(await ask(new LlmHttpError(status, 'x'))).toBe(1);
  expect(await ask(new ManagedLlmQuotaError('USER_QUOTA_EXHAUSTED', 'x'))).toBe(2);
  expect(await ask(new TypeError('fetch failed'))).toBe(1);
});

it('同时回答很多张图时排队，都能答完', async () => {
  respond = telegramFiles();
  answerImages();
  await Promise.all(Array.from({ length: 12 }, () => (chat++, say(photo()))));
  expect(sent()).toEqual(Array(12).fill('看到了'));
});

it('Claude 和 Gemini 按各自的格式收到图片', async () => {
  const { getLlmAdapter } = await import('@/llm/registry');
  const bodies: any[] = [];
  safeFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ content: [{ type: 'text', text: 'ok' }], candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  });
  const request = {
    apiKey: 'k', baseUrl: 'https://llm.test/v1', model: 'm', timeoutMs: 1000,
    messages: [
      { role: 'user' as const, content: '在吗' },
      { role: 'user' as const, content: '这个多少钱', images: [{ mediaType: 'image/png' as const, data: 'QUJD' }] },
    ],
  };
  await getLlmAdapter('anthropic').chat(request);
  expect(bodies[0].messages).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: '在吗' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        { type: 'text', text: '这个多少钱' },
      ],
    },
  ]);
  await getLlmAdapter('google_gemini').chat(request);
  expect(bodies[1].contents.at(-1).parts).toEqual([{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }, { text: '这个多少钱' }]);
});
