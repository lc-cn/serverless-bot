import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotConfig, MessageEvent } from '@/types';
import { ProactivePace } from './qq/proactive-pace';
import { SocketQueue } from '@/lib/bots/socket-queue';
import { DiscordAdapter } from './discord';
import { isGatewayMessage } from './discord/gateway';
import { QQAdapter } from './qq';
import { TelegramAdapter } from './telegram';

/** 管群要用的：说话的是谁、机器人有哪些权限、做不成是什么原因 */

const calls: { url: string; method?: string; body: any }[] = [];
let answer: (url: string, method?: string, body?: any) => Response;
const ok = (result: unknown) => Response.json({ ok: true, result });
vi.mock('@/lib/http/platform-fetch', () => ({
  platformFetch: async (url: string, init: RequestInit) => {
    if (url.includes('getAppAccessToken')) return Response.json({ access_token: 'a', expires_in: 7200 });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, method: init.method, body });
    return answer(url, init.method, body);
  },
}));
const config = (platform: string, more = {}): BotConfig => ({ id: `b${Math.random()}`, platform, name: 'b', enabled: true, config: { accessToken: '9:t', token: '9:t', appId: 'i', appSecret: 's', ...more }, ownerId: 'o', createdAt: 1, updatedAt: 1 });
const telegram = new TelegramAdapter();
const qq = new QQAdapter();
const discord = new DiscordAdapter();
beforeEach(() => {
  calls.length = 0;
  answer = () => ok({});
  for (const x of ['log', 'warn', 'error'] as const) vi.spyOn(console, x).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Telegram', () => {
  const chat = { id: -100, type: 'supergroup', title: '客户群' };
  const from = { id: 7, first_name: '小李', is_bot: false };
  const event = async (message: object, key = 'message') => (await telegram.parseEvent('b', { update_id: 1, [key]: { message_id: 1, date: 1, chat, from, text: '广告', ...message } }, {})) as MessageEvent;

  it('群主、管理员、普通人分得清；查不到时是 unknown，不能当成普通人', async () => {
    const bot = telegram.createBot(config('telegram'));
    answer = () => ok([{ status: 'creator', user: { id: 1 } }, { status: 'administrator', user: { id: 2 } }]);
    const role = async (id: number) => bot.memberRole(await event({ from: { ...from, id } }));
    expect([await role(1), await role(2), await role(7)]).toEqual(['owner', 'admin', 'normal']);
    expect(calls).toHaveLength(1);
    const blind = telegram.createBot(config('telegram'));
    answer = () => Response.json({ ok: false, error_code: 400, description: 'Bad Request' }, { status: 400 });
    expect(await blind.memberRole(await event({}))).toBe('unknown');
  });

  it('频道自动转来的不算成员说的话，匿名管理员算管理员', async () => {
    const bot = telegram.createBot(config('telegram'));
    expect(bot.isMemberSpeech(await event({}))).toBe(true);
    expect(bot.isMemberSpeech(await event({ is_automatic_forward: true, sender_chat: { id: -1, type: 'channel' } }))).toBe(false);
    expect(await bot.memberRole(await event({ sender_chat: chat }))).toBe('admin');
  });

  it('改过的消息有标记；做不成时说得出原因', async () => {
    expect(await event({ edit_date: 2 }, 'edited_message')).toMatchObject({ edited: true, groupId: '-100' });
    const bot = telegram.createBot(config('telegram'));
    const why = async (description: string) => {
      answer = () => Response.json({ ok: false, error_code: 400, description }, { status: 400 });
      const result = await bot.tryMute('-100', '7', 600);
      return result.ok || result.reason;
    };
    expect(await why('Bad Request: not enough rights to restrict/unrestrict chat member')).toBe('no_permission');
    expect(await why('Bad Request: user is an administrator of the chat')).toBe('is_admin');
    expect(await why('Bad Request: method is available only for supergroups')).toBe('needs_supergroup');
    for (const x of ['Forbidden: bot was kicked from the supergroup chat', 'Forbidden: bot is not a member of the supergroup chat']) expect(await why(x)).toBe('no_permission');
    expect(await bot.muteMember('-100', '7', 600)).toBe(false);
  });
});

describe('QQ', () => {
  const ev = (t: string, d: object) => qq.parseEvent('b', { op: 0, id: `${t}:x`, t, d }, {});

  it('权限从 bot_state 读；没开放查询时是 unknown', async () => {
    const bot = qq.createBot(config('qq'));
    answer = () => Response.json({ member_role: 'admin', recv_msg_setting: 'all', allow_proactive_msg: false, admin_permissions: [{ permission: 'recall_others_message', group_authorized: true }] });
    expect(await bot.checkAccess('G')).toEqual({ state: 'in', can: { hear: true, speak: false, delete: true, remove: false, mute: true, approve: true } });
    answer = () => Response.json({ member_role: 'admin' });
    // 没给出授权列表，不能说没有权限
    expect((await bot.checkAccess('G')).can).toEqual({ mute: true, approve: true });
    answer = () => Response.json({ code: 11253, message: 'no permission' }, { status: 403 });
    expect(await bot.checkAccess('G')).toEqual({ state: 'unknown', can: {} });
  });

  it('群设置变了只记一下，不触发流程', async () => {
    expect(await ev('GROUP_BOT_PERMISSION_CHANGE', { group_openid: 'G', timestamp: 1 })).toMatchObject({ type: 'notice', ownStatus: 'changed', recordOnly: true, groupId: 'G' });
  });

  it('带网址被拒发时，去掉网址再发一次', async () => {
    const bot = qq.createBot(config('qq'));
    answer = (_url, _method, body) => (JSON.stringify(body).includes('http') ? Response.json({ code: 40054010, message: 'url not allowed' }, { status: 400 }) : Response.json({ id: 'm1' }));
    const result = await bot.sendMessage({ type: 'group', groupId: 'G' }, [{ type: 'text', data: { text: '看这里 https://example.com/a 谢谢' } }]);
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].body)).toContain('谢谢');
    // 写明到哪个网站看；这样还不收的，连网站也不写
    expect(JSON.stringify(calls[1].body)).toContain('请到 example．com 查看');
    calls.length = 0;
    answer = (_url, _method, body) => (/http|．/.test(JSON.stringify(body)) ? Response.json({ code: 40054010, message: 'url not allowed' }, { status: 400 }) : Response.json({ id: 'm1' }));
    expect((await bot.sendMessage({ type: 'group', groupId: 'G' }, [{ type: 'text', data: { text: '看这里 https://example.com/a 谢谢' } }])).success).toBe(true);
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[2].body)).not.toContain('example');
  });

  it('主动消息：一个群一分钟 20 条，满了等下一分钟，不耽误别的群；排满了直接说', async () => {
    vi.useFakeTimers();
    const pace = new ProactivePace();
    let a = 0;
    let b = 0;
    for (let i = 0; i < 25; i++) void pace.turn('a').then(() => a++);
    for (let i = 0; i < 5; i++) void pace.turn('b').then(() => b++);
    await vi.advanceTimersByTimeAsync(1000);
    expect([a, b]).toEqual([20, 5]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(a).toBe(25);
    for (let i = 0; i < 90; i++) void pace.turn(`g${i}`).catch(() => undefined);
    await expect(pace.turn('z')).rejects.toThrow('满');
  });
});

describe('Discord', () => {
  const guild = { owner_id: '1', roles: [{ id: '100', permissions: '0' }, { id: '5', permissions: String(1 << 13) }] };
  const message = async (t: string, d: object) => (await discord.parseEvent('b', { op: 0, t, s: 1, d: { id: '11', channel_id: '300', guild_id: '100', content: '广告', timestamp: '2026-12-30T00:00:00Z', author: { id: '7', username: 'li' }, member: { roles: [] }, ...d } }, {})) as MessageEvent;

  it('有管理消息权限的也算管理员；查不到服务器是 unknown', async () => {
    const bot = discord.createBot(config('discord'));
    answer = () => Response.json(guild);
    expect(await bot.memberRole(await message('MESSAGE_CREATE', {}))).toBe('normal');
    expect(await bot.memberRole(await message('MESSAGE_CREATE', { member: { roles: ['5'] } }))).toBe('admin');
    expect(await bot.memberRole(await message('MESSAGE_CREATE', { author: { id: '1', username: 'boss' } }))).toBe('owner');
    // 刚建的身份组还没读到
    expect(await bot.memberRole(await message('MESSAGE_CREATE', { member: { roles: ['6'] } }))).toBe('unknown');
    const blind = discord.createBot(config('discord'));
    answer = () => Response.json({ code: 0 }, { status: 500 });
    expect(await blind.memberRole(await message('MESSAGE_CREATE', {}))).toBe('unknown');
  });

  it('改过内容的才处理，只是加载预览的不处理；同一条的两次修改不是重复', async () => {
    expect(isGatewayMessage({ op: 0, t: 'MESSAGE_UPDATE', d: {} } as never)).toBe(true);
    const first = await message('MESSAGE_UPDATE', { edited_timestamp: '2026-12-30T00:01:00Z' });
    const second = await message('MESSAGE_UPDATE', { edited_timestamp: '2026-12-30T00:02:00Z' });
    expect(first).toMatchObject({ edited: true, messageId: expect.stringContaining('11'), guildId: '100' });
    expect(first.id).not.toBe(second.id);
  });
});

describe('长连接排队', () => {
  type D = { id: string; g?: string; kind?: 'bad' | 'event' };
  const drain = async (list: D[], max: number) => {
    const done: string[] = [];
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const of = (x: { d?: unknown }) => x.d as D;
    const queue = new SocketQueue({ atOnce: 1, max, maxAside: 1, placeOf: (x) => of(x).g ?? 'g', canDrop: (x) => of(x).kind !== 'event', isChat: (x) => !of(x).kind, run: async (x) => { await gate; done.push(of(x).id); }, onDrop: () => done.push('丢') });
    for (const d of list) queue.add({ op: 0, t: 'x', s: 1, d } as never, 's');
    open();
    await vi.waitFor(() => expect(done).toHaveLength(list.length));
    return done;
  };

  it('太忙时先丢闲聊，同一个地方的先后不变', async () => {
    expect(await drain([{ id: '1' }, { id: '广告', kind: 'bad' }, { id: '闲聊' }, { id: '2', kind: 'bad' }], 2)).toEqual(['丢', '1', '广告', '2']);
  });

  it('没有闲聊可丢时，丢刷得最多的那个群的；被移出群这样的事不丢', async () => {
    const flood = ['a1', 'a2', 'a3', 'a4'].map((id): D => ({ id, g: 'a', kind: 'bad' }));
    const done = await drain([{ id: '0', g: 'z' }, { id: '移出', g: 'b', kind: 'event' }, { id: 'c1', g: 'c', kind: 'bad' }, ...flood], 4);
    expect(done).toEqual(['丢', '丢', '0', '移出', 'c1', 'a3', 'a4']);
  });
});
