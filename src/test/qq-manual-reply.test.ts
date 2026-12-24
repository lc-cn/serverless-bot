import { beforeEach, expect, it, vi } from 'vitest';
import type { BotConfig } from '@/types';

vi.stubEnv('KV_BACKEND', 'memory');
const calls: { path: string; body: Record<string, unknown> }[] = [];
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  if (url.includes('getAppAccessToken')) return Response.json({ access_token: 't', expires_in: 7200 });
  calls.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
  return Response.json({ id: 'sent' });
});

const text = [{ type: 'text' as const, data: { text: '你好' } }];
const config = { id: 'qq-1', platform: 'qq', name: 'q', enabled: true, config: {}, createdAt: 1, updatedAt: 1 } as BotConfig;

beforeEach(() => {
  calls.length = 0;
  vi.useRealTimers();
});

async function receive(t: string, d: Record<string, unknown>) {
  const { QQAdapter } = await import('@/adapters/qq/adapter');
  const adapter = new QQAdapter();
  const bot = adapter.getOrCreateBot(config);
  const event = await adapter.parseEvent('qq-1', { op: 0, t, d: { content: '在吗', ...d } }, {});
  await bot.noteIncoming(event!);
  return bot;
}

it('人工回复带上对方最近一条消息的编号，过了时限就不带', async () => {
  const bot = await receive('C2C_MESSAGE_CREATE', { id: 'm1', timestamp: new Date().toISOString(), author: { id: 'u1', user_openid: 'u1' } });
  expect(await bot.sendMessage({ type: 'private', userId: 'u1' }, text)).toMatchObject({ success: true });
  expect(calls[0]).toMatchObject({ path: '/v2/users/u1/messages', body: { msg_id: 'm1', content: '你好' } });

  // 较早的消息重试时不盖住新的
  await receive('C2C_MESSAGE_CREATE', { id: 'm0', timestamp: '2026-01-01T00:00:00Z', author: { id: 'u1', user_openid: 'u1' } });
  await bot.sendMessage({ type: 'private', userId: 'u1' }, text);
  expect(calls.pop()!.body).toMatchObject({ msg_id: 'm1' });

  vi.useFakeTimers({ now: Date.now() + 61 * 60 * 1000, toFake: ['Date'] });
  await bot.sendMessage({ type: 'private', userId: 'u1' }, text);
  expect(calls[1].path).toBe('/v2/users/u1/messages');
  expect(calls[1].body).not.toHaveProperty('msg_id');
});

it('频道消息发到频道，不发到群', async () => {
  const bot = await receive('AT_MESSAGE_CREATE', { id: 'm2', timestamp: new Date().toISOString(), channel_id: 'c1', guild_id: 'g1', author: { id: 'u2' } });
  await bot.sendMessage({ type: 'group', groupId: 'c1' }, text);
  expect(calls[0]).toMatchObject({ path: '/channels/c1/messages', body: { msg_id: 'm2' } });
});
