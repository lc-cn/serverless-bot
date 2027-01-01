import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotConfig, BotEvent, MessageEvent, RequestEvent } from '@/types';
import { DiscordAdapter } from './discord';
import { QQAdapter } from './qq';
import { TelegramAdapter } from './telegram';
import { WechatMpAdapter } from './wechat-mp';

/** 各平台叫法不同的事变成同一种说法；申请、撤回、转发发到平台的正确地址 */

const calls: { url: string; method?: string; body: Record<string, unknown> }[] = [];
let answer: (url: string) => Response = () => Response.json({ ok: true, result: { message_id: 9 } });
vi.mock('@/lib/http/platform-fetch', () => ({
  platformFetch: async (url: string, init: RequestInit) => {
    if (url.includes('getAppAccessToken')) return Response.json({ access_token: 'a', expires_in: 7200 });
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : {} });
    return answer(url);
  },
}));

const config = (platform: string): BotConfig => ({
  id: 'b', platform, name: 'b', enabled: true, config: { accessToken: '9:t', appId: 'i', appSecret: 's' }, ownerId: 'o', createdAt: 1, updatedAt: 1,
});
const telegram = new TelegramAdapter();
const qq = new QQAdapter();
const tg = (update: object) => telegram.parseEvent('b', { update_id: 1, ...update }, {});
const qqEvent = (t: string, d: object) => qq.parseEvent('b', { op: 0, id: `${t}:x`, t, d }, {});
const group = { id: -100, type: 'supergroup', title: '客户群' };
const xiaoli = { id: 7, is_bot: false, first_name: '小李' };

beforeEach(() => {
  calls.length = 0;
  answer = () => Response.json({ ok: true, result: { message_id: 9 } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('Telegram', () => {
  it('第一次打开、停用、进群、退群、被拉进群', async () => {
    const chat = { id: 7, type: 'private', first_name: '小李' };
    const message = { message_id: 1, date: 1, from: xiaoli };
    const own = (c: object, before: string, now: string) => tg({ my_chat_member: { chat: c, from: xiaoli, date: 1, old_chat_member: { status: before }, new_chat_member: { status: now } } });
    expect(await tg({ message: { ...message, chat, text: '/start' } })).toMatchObject({ type: 'message', happening: 'follow' });
    expect((await tg({ message: { ...message, chat, text: '/started' } }))?.happening).toBeUndefined();
    expect((await tg({ message: { ...message, chat: group, text: '/start' } }))?.happening).toBeUndefined();
    expect(await tg({ message: { ...message, chat: group, new_chat_members: [xiaoli] } })).toMatchObject({ happening: 'join' });
    expect(await tg({ message: { ...message, chat: group, left_chat_member: xiaoli } })).toMatchObject({ happening: 'leave' });
    expect(await own(chat, 'member', 'kicked')).toMatchObject({ happening: 'unfollow', sender: { userId: '7' } });
    expect(await own(group, 'left', 'member')).toMatchObject({ happening: 'added', groupId: '-100', groupName: '客户群' });
    // 重新启用不算
    expect(await own(chat, 'kicked', 'member')).toBeNull();
    // 被移出群、升成管理员只给群管理记一下，不触发流程
    expect(await own(group, 'member', 'kicked')).toMatchObject({ ownStatus: 'removed', recordOnly: true, groupId: '-100' });
    expect(await own(group, 'member', 'administrator')).toMatchObject({ ownStatus: 'changed', recordOnly: true });
  });

  it('申请进群：能先私聊他，再同意或拒绝', async () => {
    const event = (await tg({ chat_join_request: { chat: group, from: xiaoli, user_chat_id: 70, date: 1, bio: '老客户' } })) as RequestEvent;
    expect(event).toMatchObject({ type: 'request', subType: 'group_join', comment: '老客户', groupId: '-100', flag: '-100:7' });
    const bot = telegram.createBot(config('telegram'));
    await bot.reply(event, [{ type: 'text', data: { text: '你好' } }]);
    expect(calls[0]).toMatchObject({ url: expect.stringContaining('/sendMessage'), body: { chat_id: '70' } });
    expect(await bot.handleGroupRequest(event.flag, true)).toBe(true);
    expect(await bot.handleGroupRequest(event.flag, false)).toBe(true);
    expect(calls.slice(1).map((c) => [c.url.split('/').pop(), c.body])).toEqual([
      ['approveChatJoinRequest', { chat_id: '-100', user_id: 7 }],
      ['declineChatJoinRequest', { chat_id: '-100', user_id: 7 }],
    ]);
    answer = () => Response.json({ ok: false, description: 'not enough rights' });
    expect(await bot.handleGroupRequest(event.flag, true)).toBe(false);
  });

  it('删掉和原样转发收到的消息', async () => {
    const event = (await tg({ message: { message_id: 5, date: 1, from: xiaoli, chat: group, text: '广告' } })) as MessageEvent;
    const bot = telegram.createBot(config('telegram'));
    expect(await bot.recallMessage(event.messageId, event)).toBe(true);
    expect(await bot.forward({ type: 'private', userId: '1' }, event)).toEqual({ success: true, messageId: '9' });
    expect(calls.map((c) => [c.url.split('/').pop(), c.body])).toEqual([
      ['deleteMessage', { chat_id: '-100', message_id: 5 }],
      ['forwardMessage', { chat_id: '1', from_chat_id: '-100', message_id: 5 }],
    ]);
  });

  it('旧的接入缺几种事件时补上，接收地址在别处的不动', async () => {
    const { receiveEverything } = await import('@/lib/bots/telegram-connect');
    vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
    const hook = (url: string, allowed_updates?: string[]) => (answer = (u) => Response.json({ ok: true, result: u.endsWith('getWebhookInfo') ? { url, allowed_updates } : true }));
    const ours = 'https://bot.test/api/webhook/telegram/b';
    const sets = () => calls.filter((c) => c.url.endsWith('setWebhook'));
    hook('https://other.test/x');
    expect(await receiveEverything(config('telegram'))).toBe('elsewhere');
    expect(sets()).toHaveLength(0);
    hook(ours, ['message']);
    expect(await receiveEverything(config('telegram'))).toBe('connected');
    expect(sets()[0].body.allowed_updates).toContain('chat_join_request');
    hook(ours, sets()[0].body.allowed_updates as string[]);
    await receiveEverything(config('telegram'));
    expect(sets()).toHaveLength(1);
    vi.unstubAllEnvs();
  });
});

describe('QQ', () => {
  it('加好友、删好友、进群、退群、被拉进群', async () => {
    const seen = await Promise.all([
      qqEvent('FRIEND_ADD', { openid: 'U', timestamp: 1 }),
      qqEvent('FRIEND_DEL', { openid: 'U', timestamp: 1 }),
      qqEvent('GROUP_MEMBER_ADD', { group_openid: 'G', member_openid: 'M', timestamp: 1 }),
      qqEvent('GROUP_MEMBER_REMOVE', { group_openid: 'G', member_openid: 'M', timestamp: 1 }),
      qqEvent('GROUP_ADD_ROBOT', { group_openid: 'G', op_member_openid: 'O', timestamp: 1 }),
    ]);
    expect(seen.map((e) => [e?.happening, e?.sender.userId, (e as { groupId?: string }).groupId])).toEqual([
      ['follow', 'U', undefined], ['unfollow', 'U', undefined], ['join', 'M', 'G'], ['leave', 'M', 'G'], ['added', 'O', 'G'],
    ]);
  });

  it('欢迎新好友时带上事件编号，欢迎新人进群是主动发', async () => {
    const bot = qq.createBot(config('qq'));
    const hello = [{ type: 'text' as const, data: { text: '你好' } }];
    const added = (await qqEvent('FRIEND_ADD', { openid: 'U', timestamp: 1 }))!;
    expect(bot.isGreeting(added)).toBe(true);
    await bot.reply(added, hello);
    await bot.reply((await qqEvent('GROUP_MEMBER_ADD', { group_openid: 'G', member_openid: 'M', timestamp: 1 }))!, hello);
    expect(calls[0]).toMatchObject({ url: expect.stringMatching(/\/v2\/users\/U\/messages$/), body: { event_id: 'FRIEND_ADD:x', content: '你好' } });
    expect(calls[1]).toMatchObject({ url: expect.stringMatching(/\/v2\/groups\/G\/messages$/) });
    expect(calls[1].body).not.toHaveProperty('event_id');
  });

  it('申请进群：读出验证消息，同意或拒绝', async () => {
    const d = { group_openid: 'G', member_openid: 'M', join_request_id: 'r:1', username: '小李', apply_at: '2026-12-25T10:00:00+08:00' };
    const event = (await qqEvent('GROUP_JOIN_REQUEST', { ...d, verify_info: { review_qa_list: [{ question: '从哪知道的', answer: '朋友' }] } })) as RequestEvent;
    expect(event).toMatchObject({ type: 'request', comment: '从哪知道的 朋友', flag: 'G:M:r:1', sender: { nickname: '小李' } });
    expect(await qqEvent('GROUP_JOIN_REQUEST', { ...d, auto_approved: { strategy_id: 's' } })).toBeNull();
    const bot = qq.createBot(config('qq'));
    expect(await bot.handleGroupRequest(event.flag, false, '人满了')).toBe(true);
    expect(calls[0]).toMatchObject({
      url: expect.stringMatching(/\/v2\/groups\/G\/approval_join_request\/M$/),
      body: { op: 'decline', join_request_id: 'r:1', reject_reason: '人满了' },
    });
  });

  it('收全部群消息：认出 @ 自己和管理员，能撤回；成功时没有内容也算成功', async () => {
    const say = (content: string, mentions: object[] = []) =>
      qqEvent('GROUP_MESSAGE_CREATE', { id: 'm1', group_openid: 'G', content, mentions, author: { member_openid: 'M', member_role: 'admin' } }) as Promise<MessageEvent>;
    const bot = qq.createBot(config('qq'));
    const chat = await say('大家好');
    const asked = await say('<@ME> 几点开门', [{ is_you: true, member_openid: 'ME' }]);
    expect(await bot.isAddressed(chat)).toBe(false);
    expect(await bot.isAddressed(asked)).toBe(true);
    expect(asked).toMatchObject({ rawContent: '几点开门', groupId: 'G', sender: { userId: 'M', role: 'admin' } });
    const twice = await qqEvent('GROUP_AT_MESSAGE_CREATE', { id: 'm1', group_openid: 'G', content: '几点开门', author: {} });
    expect(twice?.id).toBe(asked.id);
    answer = () => new Response(null, { status: 200 });
    expect(await bot.recallMessage('m1', chat)).toBe(true);
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: expect.stringMatching(/\/v2\/groups\/G\/messages\/m1$/) });
  });
});

it('公众号的关注、取消关注、点菜单', async () => {
  const adapter = new WechatMpAdapter();
  const at = (Event: string, EventKey = '') => adapter.parseEvent('b', { MsgType: 'event', FromUserName: 'o1', CreateTime: '1', Event, EventKey }, {});
  const seen: (BotEvent | null)[] = [await at('subscribe'), await at('unsubscribe'), await at('CLICK', 'PRICE'), await at('VIEW')];
  expect(seen.map((e) => e?.happening)).toEqual(['follow', 'unfollow', 'menu', undefined]);
  expect(seen[2]).toMatchObject({ extra: { event_key: 'PRICE', matchContent: 'wechat_mp:CLICK' } });
});

it('Discord 认出能管理服务器的人', async () => {
  const adapter = new DiscordAdapter();
  const say = (permissions: string) => adapter.parseEvent('b', { id: '1', type: 2, guild_id: 'g', channel_id: 'c', data: { type: 1, name: 'hi' }, member: { user: { id: 'u', username: 'x' }, permissions } }, {});
  expect((await say('2147483656'))?.sender.role).toBe('admin');
  expect((await say('2147483648'))?.sender.role).toBe('normal');
});
