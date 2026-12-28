import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionChecker } from '@/core/flow/permission-checker';
import { MessageBuilder } from '@/core/flow/message-builder';
import type { BotConfig, Message } from '@/types';

/** 各平台收到消息后，回复发到哪里、带什么参数 */

const h = vi.hoisted(() => ({
  bot: null as unknown,
  /** 读机器人配置要多久 */
  botDelay: (() => 0) as () => number,
  run: (async () => []) as (...args: any[]) => Promise<unknown>,
  after: [] as (() => Promise<unknown>)[],
  dedupeOnSuccess: false,
}));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (task: Promise<unknown> | (() => Promise<unknown>)) =>
    void h.after.push(typeof task === 'function' ? task : () => task),
}));
vi.mock('@/lib/persistence', () => ({
  storage: {
    getBot: async () => {
      const [bot, ms] = [h.bot, h.botDelay()];
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      return bot;
    },
    getAdapter: async () => null,
    getWebhookFlowRuntimeSnapshot: async () => ({ flows: [], jobs: [], triggers: [] }),
  },
  getChatStore: () => ({ upsertContact: async () => {}, upsertGroup: async () => {}, appendMessage: async () => {} }),
}));
vi.mock('@/lib/webhook/process-webhook-flows', () => ({
  cacheWebhookChatDirectory: async () => {},
  lookUpSender: async () => {},
  runWebhookFlowPipeline: async (args: { event: any; bot: any }) => {
    await h.run(args.bot, args.event);
    await args.bot.finishEvent(args.event);
    return [];
  },
}));
vi.mock('@/lib/platform-settings', async (orig) => {
  const m = await orig<typeof import('@/lib/platform-settings')>();
  return { ...m, getPlatformSettings: async () => ({ ...m.DEFAULT_PLATFORM_SETTINGS, webhookFlowDedupeOnSuccessOnly: h.dedupeOnSuccess }) };
});

import { DiscordAdapter } from './discord';
import { QQAdapter } from './qq';
import { WechatMpAdapter } from './wechat-mp';
import { wechatMpErrorKind } from '@/lib/bots/wechat-mp-error';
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
  h.botDelay = () => 0;
  respond = () => Response.json({ id: 'm' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.includes('getAppAccessToken') || url.includes('cgi-bin/stable_token')) {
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
  POST(new NextRequest(`http://x/api/webhook/${platform}/${(h.bot as BotConfig).id}${query}`, { method: 'POST', body }), {
    params: Promise.resolve({ platform, bot_id: (h.bot as BotConfig).id }),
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
    h.bot = { ...config('wechat_mp', { appId: `app${id}`, appSecret: 's', token: 'T' }), id: `wx${botNo}` };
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

  /** 微信 5 秒收不到响应就用同一个编号重发，一共发三次 */
  const slow = async (bytes: string, seconds: number, content = 'hi') => {
    vi.useFakeTimers();
    let runs = 0;
    const run = async (bot: any, event: any) => {
      runs++;
      await new Promise((r) => setTimeout(r, seconds * 1000));
      await bot.reply(event, text(bytes));
    };
    const fields = `<MsgType>text</MsgType><Content>${content}</Content>`;
    const tries: { at: number; body: string }[] = [];
    const start = Date.now();
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < 3 && tries.length === 0; i++) {
      if (i > 0) id--;
      pending.push(
        receive(run, fields).then(async (r) => {
          const at = Date.now() - start;
          // 超过 5 秒的响应微信收不到
          if (at < (i + 1) * 5000) tries.push({ at, body: await r.text() });
        }),
      );
      await vi.advanceTimersByTimeAsync(5000);
    }
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([...pending, ...h.after.map((f) => f())]);
    };
    return { tries, settle, runs: () => runs };
  };
  const refused = () => Response.json({ errcode: 48001, errmsg: 'api unauthorized' });
  // 每个用例用自己的机器人，互不影响
  let botNo = 0;
  beforeEach(() => void botNo++);

  it('超过 5 秒时由重发的请求带回答案，只处理一次', async () => {
    const { tries, settle, runs } = await slow('慢', 8);
    expect(tries).toHaveLength(1);
    expect(tries[0].body).toContain('<![CDATA[慢]]>');
    await settle();
    expect(runs()).toBe(1);
    expect(calls).toEqual([]);
  });

  it('读配置太慢，微信断开后才读完时，由重发的请求带回答案', async () => {
    const ready = Date.now() + 8000;
    vi.useFakeTimers({ now: Date.now() });
    h.botDelay = () => ready - Date.now();
    const { tries, settle, runs } = await slow('答案', 0);
    expect(tries).toHaveLength(1);
    expect(tries[0].body).toContain('<![CDATA[答案]]>');
    await settle();
    expect(runs()).toBe(1);
    expect(calls).toEqual([]);
  });

  it('三次都在微信断开后才读完配置，答案留到对方下次说话', async () => {
    respond = refused;
    h.botDelay = () => 7000;
    const { tries, settle, runs } = await slow('晚到的答案', 0);
    expect(tries).toHaveLength(0);
    await settle();
    expect(runs()).toBe(1);
    h.botDelay = () => 0;
    const next = await slow('新答案', 0, '在吗');
    expect(next.tries[0].body).toContain('<![CDATA[晚到的答案\n新答案]]>');
  });

  it('微信断开后读不到请求内容，所以要在查数据库之前读', async () => {
    let open = true;
    h.botDelay = () => ((open = false), 1);
    const read = vi.spyOn(NextRequest.prototype, 'text');
    const seen: boolean[] = [];
    const real = Request.prototype.text;
    read.mockImplementation(function (this: Request) {
      seen.push(open);
      return real.call(this);
    });
    await receive((bot, event) => bot.reply(event, text('好')));
    expect(seen).toEqual([true]);
  });

  it('三次都来不及时先告诉对方，能补发的直接补发', async () => {
    respond = () => Response.json({ errcode: 0 });
    const { tries, settle } = await slow('很慢', 20);
    expect(tries[0].at).toBeLessThan(15_000);
    expect(tries[0].body).toContain('回复「1」查看答案');
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ touser: 'openid', text: { content: '很慢' } });
    // 知道能补发以后，不再让对方回复「1」
    const again = await slow('又很慢', 20);
    expect(again.tries[0].body).toBe('success');
    await again.settle();
  });

  it('计时器晚几毫秒才响时，第三次照样告诉对方稍后来取', async () => {
    respond = refused;
    vi.useFakeTimers();
    const set = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', (f: () => void, ms = 0) => set(f, ms > 4000 && ms <= 4500 ? ms + 5 : ms));
    const { tries, settle } = await slow('很慢', 20);
    expect(tries[0].body).toContain('回复「1」查看答案');
    await settle();
  });

  it('不能补发时存下答案，对方回复 1 时送达，不再问 AI', async () => {
    respond = refused;
    const first = await slow('存下的答案', 20);
    await first.settle();
    const next = await slow('不该出现', 0, '1');
    expect(next.tries[0].body).toContain('存下的答案');
    expect(next.tries[0].body).not.toContain('不该出现');
    expect(next.runs()).toBe(0);
    await next.settle();
    const later = await slow('正常回答', 0, '1');
    expect(later.tries[0].body).toContain('<![CDATA[正常回答]]>');
  });

  it('答案还没出来就回复 1，等它出来再送达', async () => {
    respond = refused;
    const first = await slow('答案', 18);
    const next = await slow('不该出现', 0, '1');
    expect(next.tries[0].body).toContain('<![CDATA[答案]]>');
    expect(next.runs()).toBe(0);
    await first.settle();
  });

  it('存着答案时问了别的，两个一起送达', async () => {
    respond = refused;
    await (await slow('旧答案', 20)).settle();
    const next = await slow('新答案', 0, '再问一句');
    expect(next.tries[0].body).toContain('<![CDATA[旧答案\n新答案]]>');
  });

  it('答案已经补发后才回复 1，不再问 AI', async () => {
    respond = () => Response.json({ errcode: 0 });
    const first = await slow('答案', 18);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
    const next = await slow('不该出现', 0, '1');
    expect(next.tries[0].body).toBe('success');
    expect(next.runs()).toBe(0);
    await first.settle();
    const menu = await slow('选了 1', 0, '1');
    expect(menu.tries[0].body).toContain('选了 1');
  });

  it('答案补发后聊了别的，再回复 1 时正常处理', async () => {
    respond = () => Response.json({ errcode: 0 });
    await (await slow('答案', 18)).settle();
    await (await slow('请选 1 或 2', 0, '有什么服务')).settle();
    const menu = await slow('选了 1', 0, '1');
    expect(menu.tries[0].body).toContain('选了 1');
  });

  it('两条都很慢时，前一条出来后还能取到后一条', async () => {
    respond = refused;
    const a = await slow('答案一', 18);
    const b = await slow('答案二', 20);
    const one = await slow('不该出现', 0, '1');
    expect(one.tries[0].body).toContain('答案一');
    const two = await slow('不该出现', 0, '1');
    expect(two.tries[0].body).toContain('答案二');
    await Promise.all([a.settle(), b.settle()]);
  });

  it('太长的答案没有请求来取时，存下的顺序不变', async () => {
    respond = refused;
    vi.useFakeTimers();
    const pending = receive(async (bot, event) => {
      await new Promise((r) => setTimeout(r, 6000));
      await bot.reply(event, text(`开头${'字'.repeat(900)}结尾`));
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    const one = await slow('不该出现', 0, '1');
    expect(one.tries[0].body).toContain('<![CDATA[开头');
    const two = await slow('不该出现', 0, '1');
    expect(two.tries[0].body).toContain('结尾');
  });

  it('处理到一半出错时，存着的答案不丢', async () => {
    respond = refused;
    await (await slow('旧答案', 20)).settle();
    const failed = receive(async () => Promise.reject(new Error('db')), '<MsgType>text</MsgType><Content>问</Content>');
    expect((await failed).status).toBe(500);
    const next = await slow('不该出现', 0, '1');
    expect(next.tries[0].body).toContain('旧答案');
  });

  it('只在成功后去重时，剩下的内容也能取到', async () => {
    h.dedupeOnSuccess = true;
    respond = refused;
    await receive((bot, event) => bot.reply(event, text('字'.repeat(1000))));
    const res = await receive(async () => {}, '<MsgType>text</MsgType><Content>1</Content>');
    expect(await res.text()).toContain('字字');
    h.dedupeOnSuccess = false;
  });

  it('微信没有再来取时，用客服消息接口送达', async () => {
    respond = () => Response.json({ errcode: 0 });
    vi.useFakeTimers();
    const pending = receive(async (bot, event) => {
      await new Promise((r) => setTimeout(r, 6000));
      await bot.reply(event, text('没人取'));
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    expect(calls.map((c) => c.body.text.content)).toEqual(['没人取']);
  });

  it('回复过长时按字节拆分，走客服消息接口', async () => {
    respond = () => Response.json({ errcode: 0 });
    const res = await receive((bot, event) => bot.reply(event, text('字'.repeat(1000))));
    expect(await res.text()).toBe('success');
    expect(calls.map((c) => c.body.text.content.length)).toEqual([682, 318]);
  });

  it('回复过长又不能补发时，分几次回复「1」看完', async () => {
    respond = refused;
    const seen: string[] = [];
    const read = async (res: Response) => {
      const body = /<Content><!\[CDATA\[([\s\S]*?)]]>/.exec(await res.text())![1];
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2048);
      seen.push(body);
    };
    await read(await receive((bot, event) => bot.reply(event, text('字'.repeat(1500)))));
    const one = '<MsgType>text</MsgType><Content>1</Content>';
    await read(await receive(async () => {}, one));
    await read(await receive(async () => {}, one));
    expect(seen.join('').replace(/[^字]/g, '')).toHaveLength(1500);
    expect(seen[0]).toContain('回复「1」查看后面的部分');
    expect(seen[2]).not.toContain('回复「1」');
  });

  it('主动发消息失败时说明原因，白名单要加的地址取自微信', async () => {
    const send = () => new WechatMpAdapter().createBot(config('wechat_mp', { appId: `x${++id}`, appSecret: 's' })).sendMessage({ type: 'private', userId: 'o' }, text('hi'));
    respond = refused;
    expect(wechatMpErrorKind((await send()).error!)?.kind).toBe('wechatPermission');
    vi.stubGlobal('fetch', async () => Response.json({ errcode: 40164, errmsg: 'invalid ip 203.0.113.9 ipv6 ::ffff:203.0.113.9, not in whitelist' }));
    expect(wechatMpErrorKind((await send()).error!)).toEqual({ kind: 'wechatIp', ip: '203.0.113.9' });
  });
});
