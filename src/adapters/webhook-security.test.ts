import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Adapter } from '@/core/adapter';
import type { BotConfig } from '@/types';
import { DiscordAdapter } from './discord';
import { MilkyAdapter } from './milky';
import { OneBot11Adapter } from './onebot11';
import { QQAdapter } from './qq';
import { SatoriAdapter } from './satori';
import { TelegramAdapter } from './telegram';
import { WechatMpAdapter } from './wechat-mp';

afterEach(() => vi.restoreAllMocks());

describe('verifyWebhook', () => {
  it.each<[string, Adapter]>([
    ['telegram', new TelegramAdapter()],
    ['discord', new DiscordAdapter()],
    ['qq', new QQAdapter()],
    ['onebot11', new OneBot11Adapter()],
    ['satori', new SatoriAdapter()],
    ['milky', new MilkyAdapter()],
  ])('%s 未配置密钥时拒绝', async (_name, adapter) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await adapter.verifyWebhook('{}', {}, {})).toBe(false);
  });

  it('密钥一致时通过，不一致时拒绝', async () => {
    const tg = new TelegramAdapter();
    const h = 'x-telegram-bot-api-secret-token';
    expect(await tg.verifyWebhook('{}', { [h]: 's1' }, { secret: 's1' })).toBe(true);
    expect(await tg.verifyWebhook('{}', { [h]: 's2' }, { secret: 's1' })).toBe(false);
    expect(await tg.verifyWebhook('{}', {}, { secret: 's1' })).toBe(false);
    for (const a of [new SatoriAdapter(), new MilkyAdapter(), new OneBot11Adapter()]) {
      const cfg = { webhookSecret: 's1' };
      expect(await a.verifyWebhook('{}', { authorization: 'Bearer s1' }, cfg)).toBe(true);
      expect(await a.verifyWebhook('{}', { authorization: 'Bearer s2' }, cfg)).toBe(false);
    }
  });

  it('OneBot 11 接受标准 X-Signature，并拒绝被改动的内容', async () => {
    const body = '{"post_type":"message"}';
    const sig = `sha1=${createHmac('sha1', 'k').update(body).digest('hex')}`;
    const a = new OneBot11Adapter();
    expect(await a.verifyWebhook(body, { 'x-signature': sig }, { webhookSecret: 'k' })).toBe(true);
    expect(await a.verifyWebhook(`${body} `, { 'x-signature': sig }, { webhookSecret: 'k' })).toBe(false);
  });

  it('Discord 不把配置写进日志', async () => {
    const out: unknown[] = [];
    for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...a) => void out.push(...a));
    }
    await new DiscordAdapter().verifyWebhook(
      '{}',
      { 'x-signature-ed25519': 'ab'.repeat(64), 'x-signature-timestamp': '1' },
      { token: 'TOKEN_VALUE', publicKey: 'cd'.repeat(32) },
    );
    expect(JSON.stringify(out)).not.toContain('TOKEN_VALUE');
  });
});

describe('事件 ID', () => {
  const chat = { id: 1, type: 'private' };
  const cases: [string, Adapter, unknown, unknown][] = [
    [
      'telegram',
      new TelegramAdapter(),
      { update_id: 1, message: { message_id: 9, date: 1, chat, text: 'hi' } },
      { update_id: 2, message: { message_id: 10, date: 1, chat, text: 'hi' } },
    ],
    [
      'discord',
      new DiscordAdapter(),
      { id: '1', type: 2, data: { type: 1, name: 'a' } },
      { id: '2', type: 2, data: { type: 1, name: 'a' } },
    ],
    [
      'qq 消息',
      new QQAdapter(),
      { op: 0, id: 'e1', t: 'C2C_MESSAGE_CREATE', d: { id: 'm1', content: 'hi' } },
      { op: 0, id: 'e2', t: 'C2C_MESSAGE_CREATE', d: { id: 'm2', content: 'hi' } },
    ],
    [
      'qq 通知',
      new QQAdapter(),
      { op: 0, id: 'e1', t: 'GROUP_ADD_ROBOT', d: { timestamp: 1 } },
      { op: 0, id: 'e2', t: 'GROUP_ADD_ROBOT', d: { timestamp: 1 } },
    ],
    [
      'onebot11 消息',
      new OneBot11Adapter(),
      { post_type: 'message', message_type: 'private', user_id: 1, message_id: 1, time: 1, message: 'hi' },
      { post_type: 'message', message_type: 'private', user_id: 1, message_id: 2, time: 1, message: 'hi' },
    ],
    [
      'onebot11 通知',
      new OneBot11Adapter(),
      { post_type: 'notice', notice_type: 'friend_add', user_id: 1, time: 1 },
      { post_type: 'notice', notice_type: 'friend_add', user_id: 1, time: 2 },
    ],
    [
      'satori',
      new SatoriAdapter(),
      { type: 'message-created', channel: { id: 'c' }, user: { id: 'u' }, message: { id: '1', content: 'hi' } },
      { type: 'message-created', channel: { id: 'c' }, user: { id: 'u' }, message: { id: '2', content: 'hi' } },
    ],
    [
      'milky',
      new MilkyAdapter(),
      { event_type: 'message_receive', time: 1, data: { message_scene: 'friend', peer_id: 1, sender_id: 1, message_seq: 1 } },
      { event_type: 'message_receive', time: 1, data: { message_scene: 'friend', peer_id: 1, sender_id: 1, message_seq: 2 } },
    ],
    [
      'wechat 消息',
      new WechatMpAdapter(),
      { MsgType: 'text', FromUserName: 'u', CreateTime: '1', MsgId: '1', Content: 'hi' },
      { MsgType: 'text', FromUserName: 'u', CreateTime: '1', MsgId: '2', Content: 'hi' },
    ],
    [
      'wechat 事件',
      new WechatMpAdapter(),
      { MsgType: 'event', FromUserName: 'u', CreateTime: '1', Event: 'CLICK', EventKey: 'a' },
      { MsgType: 'event', FromUserName: 'u', CreateTime: '1', Event: 'CLICK', EventKey: 'b' },
    ],
  ];

  it('微信同一秒的两条模板消息回执不会互相覆盖', async () => {
    const receipt = (MsgID: string) => ({
      MsgType: 'event', FromUserName: 'u', CreateTime: '1', Event: 'TEMPLATESENDJOBFINISH', MsgID,
    });
    const a = new WechatMpAdapter();
    expect((await a.parseEvent('b', receipt('1'), {}))?.id).not.toBe((await a.parseEvent('b', receipt('2'), {}))?.id);
  });

  it.each(cases)('%s：重发时相同，新事件不同', async (_name, adapter, a, b) => {
    const id = async (raw: unknown) => (await adapter.parseEvent('b', raw, {}))?.id;
    const first = await id(a);
    expect(first).toBeTruthy();
    expect(await id(structuredClone(a))).toBe(first);
    expect(await id(b)).not.toBe(first);
  });

  it('没有时间的无 ID 事件不去重', async () => {
    const raw = { post_type: 'notice', notice_type: 'friend_add', user_id: 1 };
    const a = new OneBot11Adapter();
    expect((await a.parseEvent('b', raw, {}))?.id).not.toBe((await a.parseEvent('b', raw, {}))?.id);
  });
});

describe('getOrCreateBot', () => {
  it('配置不变时复用，变化后重建', () => {
    const cfg = (accessToken: string) =>
      ({ id: 'b', platform: 'telegram', name: 'n', enabled: true, config: { accessToken } }) as unknown as BotConfig;
    const a = new TelegramAdapter();
    const first = a.getOrCreateBot(cfg('t1'));
    expect(a.getOrCreateBot(cfg('t1'))).toBe(first);
    const second = a.getOrCreateBot(cfg('t2'));
    expect(second).not.toBe(first);
    expect(a.getBot('b')).toBe(second);
  });
});
