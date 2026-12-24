import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionChecker } from '@/core/flow/permission-checker';
import { MessageBuilder } from '@/core/flow/message-builder';
import type { BotConfig, Message } from '@/types';

/** 各平台收到消息后，回复发到哪里、带什么参数 */

const h = vi.hoisted(() => ({
  bot: null as unknown,
  run: (async () => []) as (...args: any[]) => Promise<unknown>,
  after: [] as (() => Promise<unknown>)[],
}));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (task: Promise<unknown> | (() => Promise<unknown>)) =>
    void h.after.push(typeof task === 'function' ? task : () => task),
}));
vi.mock('@/lib/persistence', () => ({
  storage: {
    getBot: async () => h.bot,
    getAdapter: async () => null,
    getWebhookFlowRuntimeSnapshot: async () => ({ flows: [], jobs: [], triggers: [] }),
  },
  getChatStore: () => ({ upsertContact: async () => {}, upsertGroup: async () => {}, appendMessage: async () => {} }),
}));
vi.mock('@/lib/webhook/process-webhook-flows', () => ({
  cacheWebhookChatDirectory: async () => {},
  runWebhookFlowPipeline: async (args: { event: any; bot: any }) => {
    await h.run(args.bot, args.event);
    await args.bot.finishEvent(args.event);
    return [];
  },
}));
vi.mock('@/lib/platform-settings', async (orig) => {
  const m = await orig<typeof import('@/lib/platform-settings')>();
  return { ...m, getPlatformSettings: async () => m.DEFAULT_PLATFORM_SETTINGS };
});

import { DiscordAdapter } from './discord';
import { QQAdapter } from './qq';
import { WechatMpAdapter } from './wechat-mp';
import { POST } from '@/app/api/webhook/[platform]/[bot_id]/route';

type Call = { method: string; url: string; body: any };
let calls: Call[];
let respond: (call: Call) => Response;

const text = (t: string): Message => new MessageBuilder().text(t).build();
const config = (platform: string, cfg: object) =>
  ({ id: 'b', platform, name: 'n', enabled: true, ownerId: 'u', config: cfg, createdAt: 0, updatedAt: 0 }) as unknown as BotConfig;

beforeEach(() => {
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('HTTPS_PROXY', '');
  vi.stubEnv('HTTP_PROXY', '');
  calls = [];
  h.after = [];
  respond = () => Response.json({ id: 'm' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.includes('getAppAccessToken') || url.includes('cgi-bin/token')) {
      return Response.json({ access_token: 'tok', expires_in: 7200 });
    }
    const call = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return respond(call);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('QQ', () => {
  const adapter = new QQAdapter();
  const reply = async (t: string, d: object, times = 1) => {
    const event = await adapter.parseEvent('b', { op: 0, id: `e:${t}`, t, d }, {});
    const bot = adapter.createBot(config('qq', { appId: 'a', appSecret: 's' }));
    for (let i = 0; i < times; i++) expect(await bot.reply(event!, text('hi'))).toMatchObject({ success: true });
    return calls.map((c) => ({ path: new URL(c.url).pathname, ...c.body }));
  };
  const base = { id: 'MSG', content: 'x', timestamp: '2026-01-01T00:00:00Z' };

  it('群聊：带原消息编号，多次回复的序号不同', async () => {
    const sent = await reply('GROUP_AT_MESSAGE_CREATE', { ...base, group_openid: 'G', author: { member_openid: 'M' } }, 2);
    expect(sent[0]).toMatchObject({ path: '/v2/groups/G/messages', msg_id: 'MSG', msg_type: 0, content: 'hi' });
    expect(sent[0].msg_seq).not.toBe(sent[1].msg_seq);
  });

  it.each([
    ['单聊', 'C2C_MESSAGE_CREATE', { author: { user_openid: 'U' } }, '/v2/users/U/messages'],
    ['频道', 'AT_MESSAGE_CREATE', { guild_id: 'GU', channel_id: 'C', author: { id: '1' } }, '/channels/C/messages'],
    ['频道私信', 'DIRECT_MESSAGE_CREATE', { guild_id: 'GU', channel_id: 'C', author: { id: '1' } }, '/dms/GU/messages'],
  ])('%s', async (_name, t, d, path) => {
    expect(await reply(t, { ...base, ...d })).toMatchObject([{ path, msg_id: 'MSG', content: 'hi' }]);
  });
});

const deliver = (platform: string, body: string, query = '') =>
  POST(new NextRequest(`http://x/api/webhook/${platform}/b${query}`, { method: 'POST', body }), {
    params: Promise.resolve({ platform, bot_id: 'b' }),
  });

describe('Discord', () => {
  let id = 0;
  const command = () =>
    JSON.stringify({
      id: `i${++id}`, type: 2, token: 'TOK', application_id: 'APP', guild_id: 'GUILD', channel_id: 'CHAN',
      member: { user: { id: '1', username: 'u' } }, data: { type: 1, name: 'hi' },
    });
  const start = async (run: (bot: any, event: any) => Promise<unknown>) => {
    h.bot = config('discord', { token: 't', publicKey: 'k' });
    h.run = run;
    vi.spyOn(DiscordAdapter.prototype, 'verifyWebhook').mockResolvedValue(true);
    const res = await deliver('discord', command());
    return res.json();
  };
  const short = () => calls.map((c) => [c.method, c.url.replace('https://discord.com/api/v10', ''), c.body?.content?.length]);

  it('先响应“正在思考”，流程在后台运行；第一条回复改写它，之后的追加', async () => {
    const run = vi.fn(async (bot: any, event: any) => {
      await bot.reply(event, text('x'.repeat(2001)));
      await bot.reply(event, text('ab'));
    });
    expect(await start(run)).toEqual({ type: 5 });
    expect(run).not.toHaveBeenCalled();
    await h.after[0]();
    expect(short()).toEqual([
      ['PATCH', '/webhooks/APP/TOK/messages/@original', 2000],
      ['POST', '/webhooks/APP/TOK', 1],
      ['POST', '/webhooks/APP/TOK', 2],
    ]);
  });

  it('没有流程回复时撤掉“正在思考”', async () => {
    respond = () => new Response(null, { status: 204 });
    await start(async () => {});
    await h.after[0]();
    expect(short()).toEqual([['DELETE', '/webhooks/APP/TOK/messages/@original', undefined]]);
  });

  it('主动发送用频道编号', async () => {
    await start(async (bot, event) => bot.sendMessage({ type: 'group', groupId: event.groupId }, text('a')));
    await h.after[0]();
    expect(calls[0].url).toContain('/channels/CHAN/messages');
  });

  it('权限名单填频道或服务器都有效，查资料用服务器编号', async () => {
    const event = (await new DiscordAdapter().parseEvent('b', JSON.parse(command()), {}))!;
    const check = (rule: object) =>
      PermissionChecker.check(event, { allowRoles: ['normal'], allowEnvironments: ['group'], ...rule } as never);
    expect(check({ allowGroups: ['GUILD'] })).toBe(true);
    expect(check({ allowGroups: ['CHAN'] })).toBe(true);
    expect(check({ allowGroups: ['x'] })).toBe(false);
    expect(check({ denyGroups: ['GUILD'] })).toBe(false);
    respond = (c) => Response.json(c.url.includes('/channels/') ? { guild_id: 'GUILD' } : { id: 'GUILD', name: 'G' });
    await new DiscordAdapter().createBot(config('discord', { token: 't' })).getGroupDetail('CHAN');
    expect(calls[1].url).toContain('/guilds/GUILD');
  });
});

describe('微信公众号', () => {
  let id = 0;
  const receive = (run: (bot: any, event: any) => Promise<unknown>, fields = '<MsgType>text</MsgType><Content>hi</Content>') => {
    h.bot = config('wechat_mp', { appId: `app${id}`, appSecret: 's', token: 'T' });
    h.run = run;
    const signature = createHash('sha1').update(['T', '1', 'n'].sort().join('')).digest('hex');
    return deliver(
      'wechat_mp',
      `<xml><ToUserName>gh</ToUserName><FromUserName>openid</FromUserName><CreateTime>${++id}</CreateTime><MsgId>${id}</MsgId>${fields}</xml>`,
      `?timestamp=1&nonce=n&signature=${signature}`,
    );
  };

  it('明文模式随响应回复，多条合并', async () => {
    const res = await receive(async (bot, event) => {
      await bot.reply(event, text('一'));
      await bot.reply(event, text('二'));
    });
    const xml = await res.text();
    expect(xml).toContain('<ToUserName><![CDATA[openid]]></ToUserName>');
    expect(xml).toContain('<Content><![CDATA[一\n二]]></Content>');
    expect(calls).toEqual([]);
  });

  it('用户关注时也能回复', async () => {
    const res = await receive((bot, event) => bot.reply(event, text('欢迎')), '<MsgType>event</MsgType><Event>subscribe</Event>');
    expect(await res.text()).toContain('欢迎');
  });

  it('流程太慢时先响应，回复改走客服消息接口', async () => {
    vi.useFakeTimers();
    respond = () => Response.json({ errcode: 0 });
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const pending = receive(async (bot, event) => {
      await gate;
      await bot.reply(event, text('慢'));
    });
    await vi.advanceTimersByTimeAsync(4600);
    expect(await (await pending).text()).toBe('success');
    finish();
    await h.after[0]();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/message/custom/send');
    expect(calls[0].body).toMatchObject({ touser: 'openid', text: { content: '慢' } });
  });

  it('回复过长时按字节拆分，走客服消息接口', async () => {
    respond = () => Response.json({ errcode: 0 });
    const res = await receive((bot, event) => bot.reply(event, text('字'.repeat(1000))));
    expect(await res.text()).toBe('success');
    expect(calls.map((c) => c.body.text.content.length)).toEqual([682, 318]);
  });
});
