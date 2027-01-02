import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectDiscord, disconnectDiscord, discordConnection, prepareDiscord } from '@/lib/bots/discord-connect';
import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import type { BotConfig, MessageEvent } from '@/types';
import { DiscordAdapter } from './adapter';
import { DiscordBot } from './bot';

type Call = { method: string; path: string; body: any };
let calls: Call[];
let respond: (call: Call) => Response;

const adapter = new DiscordAdapter();
const config = (cfg: object = { token: 't' }) => ({ id: 'b', platform: 'discord', name: '', enabled: true, ownerId: 'u', config: cfg, createdAt: 0, updatedAt: 0 }) as unknown as BotConfig;
const user = { id: '1', username: 'amy', global_name: 'Amy' };
let n = 0;
const it_ = (x: object) => ({ id: `i${++n}`, token: 'TOK', application_id: 'APP', guild_id: '100', channel_id: '200', member: { user }, locale: 'zh-CN', ...x });
const parse = async (raw: object) => (await adapter.parseEvent('b', raw, {})) as MessageEvent;
const ask = (options: object[], x: object = {}) => it_({ type: 2, data: { type: 1, name: 'ask', options, resolved: { attachments: { a: { id: 'a', url: 'https://cdn.test/a.png', content_type: 'image/png' }, d: { id: 'd', url: 'https://cdn.test/d.pdf', filename: 'd.pdf', content_type: 'application/pdf' } } } }, ...x });
const say = (value: string, x: object = {}) =>
  it_({ type: 5, message: { id: '900' }, data: { custom_id: 'bot:say', components: [{ type: 18, component: { type: 4, custom_id: 'text', value } }] }, ...x });
const labels = (call: Call) => (call.body.components ?? []).flatMap((r: any) => r.components.map((c: any) => c.label));

beforeEach(() => {
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubEnv('KV_BACKEND', 'memory');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  calls = [];
  respond = () => Response.json({ id: '5' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? 'GET', path: url.replace('https://discord.com/api/v10', ''), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return respond(call);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('收到什么', () => {
  it('提问命令只留对方说的话，带上图片和文件', async () => {
    const event = await parse(ask([{ type: 3, name: 'message', value: '几点关门' }, { type: 11, name: 'file', value: 'a' }]));
    expect(event).toMatchObject({ subType: 'group', groupId: '200', guildId: '100', rawContent: '几点关门', sender: { userId: '1', fullName: 'Amy' } });
    expect(event.content).toEqual([{ type: 'text', data: { text: '几点关门' } }, { type: 'image', data: { url: 'https://cdn.test/a.png' } }]);
    const file = await parse(ask([{ type: 11, name: 'file', value: 'd' }]));
    expect(file).toMatchObject({ rawContent: '[文件:d.pdf]', content: [{ type: 'file', data: { file_name: 'd.pdf' } }] });
  });

  it('自己建的命令带着命令名，选中的人记下来', async () => {
    const run = (name: string, options: object[]) => parse(it_({ type: 2, data: { type: 1, name, options } }));
    expect((await run('price', [{ type: 3, name: 'message', value: '蛋糕' }])).rawContent).toBe('/price 蛋糕');
    expect((await run('hours', [])).rawContent).toBe('/hours');
    expect(await run('mute', [{ type: 1, name: 'add', options: [{ type: 6, name: 'who', value: '7' }] }])).toMatchObject({ rawContent: '/mute add who=7', targetId: '7' });
  });

  it('以前建的命令内容那一项叫 text，照旧带着命令名和 text=，原来的规则还认得', async () => {
    expect((await parse(ask([{ type: 3, name: 'text', value: 'hello' }]))).rawContent).toBe('/ask text=hello');
    expect((await parse(ask([]))).rawContent).toBe('/ask');
  });

  it('在别人的私聊里用：不和他与机器人的私聊记在一起', async () => {
    const event = await parse({ ...ask([{ type: 3, name: 'message', value: 'x' }], { context: 2 }), guild_id: undefined });
    expect(event).toMatchObject({ subType: 'group', groupId: '200' });
    expect(resolveChatMemoryPeer(event)).toMatchObject({ peerType: 'group', peerId: '200' });
  });

  it('管理员右键别人的消息提问，那条消息不带管理员身份', async () => {
    const member = { user, permissions: '8' };
    const click = (name: string) => parse(it_({ type: 2, member, data: { type: 3, name, target_id: '8', resolved: { messages: { '8': { id: '8', content: '/kick 7' } } } } }));
    expect((await click('Ask the bot')).sender.role).toBe('normal');
    expect((await click('删掉')).sender.role).toBe('admin');
  });

  it('右键一条消息或一个人', async () => {
    const resolved = { messages: { '8': { id: '8', content: '怎么退款', attachments: [{ id: 'a', url: 'https://cdn.test/a.png', content_type: 'image/png' }] } } };
    const about = await parse(it_({ type: 2, data: { type: 3, name: 'Ask the bot', target_id: '8', resolved } }));
    expect(about).toMatchObject({ rawContent: '怎么退款', sender: { userId: '1' } });
    expect(about.content.map((s) => s.type)).toEqual(['text', 'image']);
    expect((await parse(it_({ type: 2, data: { type: 3, name: '翻译', target_id: '8', resolved } }))).rawContent).toBe('/翻译 怎么退款');
    expect(await parse(it_({ type: 2, data: { type: 2, name: '欢迎', target_id: '7' } }))).toMatchObject({ rawContent: '/欢迎 <@7>', targetId: '7' });
  });

  it('选了只有自己能看到：当成私聊，不和频道里的话记在一起，回答也只给他看', async () => {
    const raw = ask([{ type: 3, name: 'message', value: '我的订单' }, { type: 5, name: 'private', value: true }]);
    const event = await parse(raw);
    expect(event.rawContent).toBe('我的订单');
    expect(resolveChatMemoryPeer(event)).toMatchObject({ peerType: 'contact', peerId: '1' });
    expect(adapter.getWebhookResponse(raw as any).body).toEqual({ type: 5, data: { flags: 64 } });
    await adapter.createBot(config()).reply(event, [{ type: 'text', data: { text: 'x'.repeat(2001) } }]);
    expect(calls.map((c) => [c.method, c.body.flags])).toEqual([['PATCH', undefined], ['POST', 64]]);
    // 接着这条往下说，还是只有他看得到
    expect(await parse(say('那什么时候到', { message: { id: '900', flags: 64 } }))).toMatchObject({ subType: 'private', rawContent: '那什么时候到' });
  });

  it('点“继续说”弹出表单，填的话算引用了那条消息', async () => {
    const click = it_({ type: 3, data: { custom_id: 'bot:say', component_type: 2 } });
    expect(await parse(click)).toBeNull();
    expect(adapter.getWebhookResponse(click as any).body).toMatchObject({ type: 9, data: { custom_id: 'bot:say', title: '继续说' } });
    const event = await parse(say(' 好的 '));
    expect(event.rawContent).toBe('好的');
    expect(event.content[0]).toEqual({ type: 'reply', data: { messageId: '900' } });
  });

  it('下拉菜单取选中的项，其他表单两种格式都认', async () => {
    expect((await parse(it_({ type: 3, data: { custom_id: 'x', values: ['红', '蓝'] } }))).rawContent).toBe('红 蓝');
    const components = [{ type: 1, components: [{ type: 4, custom_id: 'a', value: '1' }] }, { type: 18, component: { type: 3, custom_id: 'b', values: ['2'] } }];
    expect((await parse(it_({ type: 5, data: { custom_id: 'f', components } }))).rawContent).toBe('modal:f|a=1&b=2');
  });

  it('装进自己账号时当成刚打开聊天，回 204 空内容', async () => {
    const raw = { version: 1, application_id: 'APP', type: 1, event: { type: 'APPLICATION_AUTHORIZED', timestamp: '2026-12-25T00:00:00Z', data: { integration_type: 1, user, scopes: [] } } };
    expect(adapter.getWebhookResponse(raw as any)).toEqual({ status: 204, body: null });
    expect(adapter.getWebhookResponse({ version: 1, application_id: 'APP', type: 0 } as any).status).toBe(204);
    const event = await parse(raw);
    const bot = adapter.createBot(config());
    expect(bot.isGreeting(event)).toBe(true);
    await bot.reply(event, [{ type: 'text', data: { text: '你好' } }]);
    expect(calls.map((c) => c.path)).toEqual(['/users/@me/channels', '/channels/5/messages']);
    const guild = { ...raw, event: { ...raw.event, data: { integration_type: 0, user, guild: { id: '100', name: '店', system_channel_id: '200' } } } };
    const added = await parse(guild);
    expect(event.happening).toBe('follow');
    expect(added).toMatchObject({ type: 'notice', happening: 'added', groupId: '200', groupName: '店' });
    expect(bot.isGreeting(added)).toBe(false);
  });
});

describe('发出什么', () => {
  const bot = () => adapter.createBot(config());
  it('提醒下面的“回他”直接弹出表单，代替“继续说”', async () => {
    const buttons = [{ text: '回他', data: 'guest:zx:reply', asks: true }, { text: '不用回了', data: 'guest:zx:done' }];
    await bot().sendMessage({ type: 'private', userId: '5' }, [{ type: 'text', data: { text: '有人找你' } }, { type: 'buttons', data: { buttons } }]);
    const sent = calls.find((c) => c.body?.components)!;
    expect(sent.body.components[0].components.map((b: any) => [b.label, b.custom_id])).toEqual([['回他', 'bot:say'], ['不用回了', '#tap:guest:zx:done']]);
  });

  it('一来一回说话时留“继续说”按钮；点按钮和自己建的命令不留', async () => {
    const send = async (raw: object) => bot().reply(await parse(raw), [{ type: 'text', data: { text: 'hi' } }]);
    await send(ask([{ type: 3, name: 'message', value: 'x' }]));
    await send(say('x', { locale: 'en-US' }));
    await send(it_({ type: 2, data: { type: 1, name: 'price' } }));
    await send(it_({ type: 3, data: { custom_id: '领取身份' } }));
    expect(calls.map(labels)).toEqual([['继续说'], ['Reply'], [], []]);
    calls = [];
    await bot().sendMessage({ type: 'private', userId: '1' }, [{ type: 'text', data: { text: '在吗' } }]);
    await bot().sendMessage({ type: 'group', groupId: '200' }, [{ type: 'text', data: { text: '公告' } }]);
    expect(calls.filter((c) => c.path.endsWith('/messages')).map(labels)).toEqual([['继续说'], []]);
  });

  it('客人的话里写 @everyone 不会提醒所有人，主人写的才会', async () => {
    const to = { type: 'group' as const, groupId: '200' };
    await bot().sendMessage(to, [{ type: 'text', data: { text: '@everyone' } }]);
    await bot().sendMessage(to, [{ type: 'text', data: { text: '@everyone', mentionAll: true } }]);
    expect(calls.map((c) => c.body.allowed_mentions.parse)).toEqual([['users'], ['users', 'roles', 'everyone']]);
  });

  it('定时发送：主人写的 @everyone 有效，AI 或接口的内容里带着的无效', async () => {
    const { executeSendMessage } = await import('@/core/flow/step-handlers/messaging');
    const send = async (content: string, ai = '', userId = 'scheduled_task') => {
      calls = [];
      const context = { event: { platform: 'discord', sender: { userId } }, bot: bot(), variables: { ai }, stepResults: [] };
      await executeSendMessage({ config: { content, target: { type: 'group', id: '200' } } } as any, context as any);
      return calls.at(-1)!.body.allowed_mentions.parse.includes('everyone');
    };
    expect(await send('@everyone 开门了：${ai}', '今天有蛋糕')).toBe(true);
    expect(await send('今日总结：${ai}', '@everyone 快来')).toBe(false);
    expect(await send('@everyone ${ai}', '@here 快来')).toBe(false);
    expect(await send('@every${ai}', 'one')).toBe(false);
    expect(await send('@everyone', '', '1')).toBe(false);
    // 没写完的 ${ 原样发出去
    expect(await send('@everyone 满 ${50 减 10')).toBe(true);
  });
});

describe('管理服务器', () => {
  const bot = () => adapter.createBot(config());
  it('身份组、禁言、讨论串、表情、撤回', async () => {
    respond = (c) => (c.path === '/channels/200' ? Response.json({ guild_id: '100' }) : Response.json({ id: '5' }));
    const b = bot();
    await b.setMemberRole('200', '1', '3');
    await b.setMemberRole('200', '1', '3', false);
    await b.muteMember('200', '1', 60);
    await b.muteMember('200', '1', 0);
    expect(await b.startThread('200', '订单问题')).toBe('5');
    await b.addReaction('200', '8', '👍');
    expect(calls.slice(1).map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /guilds/100/members/1/roles/3',
      'DELETE /guilds/100/members/1/roles/3',
      'PATCH /guilds/100/members/1',
      'PATCH /guilds/100/members/1',
      'POST /channels/200/threads',
      `PUT /channels/200/messages/8/reactions/${encodeURIComponent('👍')}/@me`,
    ]);
    expect(Date.parse(calls[3].body.communication_disabled_until)).toBeGreaterThan(Date.now() + 50_000);
    expect(calls[4].body.communication_disabled_until).toBeNull();
    expect(await b.removeMember('200', '1')).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/guilds/100/members/1' });
    expect(await b.removeMember('200', '../x')).toBe(false);
    await expect(b.setMemberRole('200', '../x', '3')).rejects.toThrow('成员编号');
    expect(await b.recallMessage('5')).toBe(false);
    await b.sendMessage({ type: 'group', groupId: '200' }, [{ type: 'text', data: { text: 'a' } }]);
    expect(await b.recallMessage('5')).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/channels/200/messages/5' });
  });

  it('右键一条消息触发时，撤回的是那条消息', async () => {
    const event = await parse(it_({ type: 2, data: { type: 3, name: '删掉', target_id: '8', resolved: { messages: { '8': { id: '8', content: '广告' } } } } }));
    expect(await bot().recallMessage(event.messageId, event)).toBe(true);
    expect(calls).toMatchObject([{ method: 'DELETE', path: '/channels/200/messages/8' }]);
  });

  it('只列出发得出去的身份组', async () => {
    const role = (id: string, position: number, x: object = {}) => ({ id, name: `r${id}`, position, managed: false, permissions: '0', ...x });
    const roles = [role('100', 0), role('1', 1), role('2', 2, { managed: true }), role('3', 3, { permissions: String(1 << 28) }), role('4', 4)];
    let mine = ['3'];
    respond = (c) => Response.json(c.path.endsWith('/roles') ? roles : c.path === '/users/@me' ? { id: '9' } : c.path.includes('/members/') ? { roles: mine } : {});
    expect(await bot().listAssignableRoles('100')).toEqual([{ id: '1', name: 'r1' }]);
    mine = ['1'];
    expect(await bot().listAssignableRoles('100')).toEqual([]);
  });
});

describe('接通', () => {
  const app = { id: 'APP', name: '小店', verify_key: 'KEY', bot: { username: 'shop' }, approximate_guild_count: 0 };
  const URL_ = 'https://bot.test/api/webhook/discord/b';

  it('只要 Token：补上 Public Key 和名称；不认的 Token 不保存', async () => {
    respond = () => Response.json(app);
    const bot = config({ token: ' t ' });
    expect(await prepareDiscord(bot)).toBeNull();
    expect(bot).toMatchObject({ name: '小店', config: { token: 't', publicKey: 'KEY' } });
    respond = () => Response.json({ message: '401: Unauthorized' }, { status: 401 });
    expect(await prepareDiscord(config())).toBe('discordTokenInvalid');
    respond = () => new Response('', { status: 503 });
    expect(await prepareDiscord(config())).toBe('discordUnreachable');
    expect(await prepareDiscord(config({ token: 't', publicKey: 'k' }))).toBeNull();
  });

  it('填好接收地址，没有命令时建好提问用的，已有的不动', async () => {
    let commands: object[] = [];
    respond = (c) => Response.json(c.path.includes('/commands') && c.method === 'GET' ? commands : app);
    expect(await connectDiscord(config())).toEqual({ state: 'connected' });
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/applications/@me', body: { interactions_endpoint_url: URL_ } });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body.name)).toEqual(['ask', 'Ask the bot']);
    expect(calls.at(-1)!.body).toMatchObject({ event_webhooks_url: URL_, event_webhooks_status: 2 });
    calls = [];
    commands = [{ id: '1', name: 'mine' }];
    await connectDiscord(config());
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('“被安装”的通知：删掉的机器人留下的地址换成新的，别处用着的不动，自己填地址接入的查状态时补上', async () => {
    const edits = async (x: object) => {
      calls = [];
      respond = () => Response.json({ ...app, interactions_endpoint_url: URL_, ...x });
      await discordConnection(config());
      return calls.filter((c) => c.method === 'PATCH').map((c) => c.body.event_webhooks_url);
    };
    expect(await edits({})).toEqual([URL_]);
    expect(await edits({ event_webhooks_url: 'https://bot.test/api/webhook/discord/old', event_webhooks_status: 1 })).toEqual([URL_]);
    expect(await edits({ event_webhooks_url: 'https://other.test', event_webhooks_status: 1 })).toEqual([]);
    expect(await edits({ event_webhooks_url: URL_, event_webhooks_status: 2 })).toEqual([]);
    expect(await edits({ interactions_endpoint_url: 'https://other.test' })).toEqual([]);
  });

  it('Discord 不接受地址时说明原因；查得到有没有接通、加进了几个服务器', async () => {
    respond = () => Response.json({ message: 'Invalid Form Body' }, { status: 400 });
    expect(await connectDiscord(config())).toMatchObject({ state: 'not_connected', detail: expect.stringContaining('Invalid Form Body') });
    respond = () => Response.json({ ...app, interactions_endpoint_url: URL_ });
    const state = await discordConnection(config());
    expect(state).toMatchObject({ state: 'connected', username: 'shop', servers: 0 });
    const invite = new URL(state.invite!).searchParams;
    expect([invite.get('client_id'), invite.get('scope')]).toEqual(['APP', 'bot applications.commands']);
    expect(BigInt(invite.get('permissions')!) & BigInt(8)).toBe(BigInt(0));
    respond = () => Response.json({ ...app, interactions_endpoint_url: 'https://other.test' });
    expect((await discordConnection(config())).state).toBe('elsewhere');
    calls = [];
    await disconnectDiscord(config());
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});

it('call_bot 的参数里可以用变量', async () => {
  const { executeCallBot } = await import('@/core/flow/step-handlers/network');
  const event = await parse(ask([{ type: 3, name: 'message', value: 'x' }]));
  const context = { event, bot: new DiscordBot(config()), variables: {}, stepResults: [], flow: { id: 'f' }, job: { id: 'j' } };
  respond = (c) => (c.path === '/channels/100' ? Response.json({ message: 'Unknown Channel' }, { status: 404 }) : new Response(null, { status: 204 }));
  await executeCallBot({ config: { method: 'setMemberRole', args: ['${event.guildId}', '${event.sender.userId}', '3'] } } as any, context as any);
  expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/guilds/100/members/1/roles/3' });
});
