import { beforeEach, expect, it, vi } from 'vitest';
import type { BotConfig } from '@/types';

vi.stubEnv('KV_BACKEND', 'memory');
const calls: { path: string; body: Record<string, unknown> }[] = [];
let refuse: (body: Record<string, unknown>) => boolean = () => false;
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  if (url.includes('getAppAccessToken')) return Response.json({ access_token: 't', expires_in: 7200 });
  const body = JSON.parse(String(init.body));
  calls.push({ path: new URL(url).pathname, body });
  if (refuse(body)) return new Response('limit', { status: 400 });
  return Response.json({ id: 'sent' });
});

const text = [{ type: 'text' as const, data: { text: '你好' } }];
const config = { id: 'qq-1', platform: 'qq', name: 'q', enabled: true, config: {}, createdAt: 1, updatedAt: 1 } as BotConfig;

beforeEach(() => {
  calls.length = 0;
  refuse = () => false;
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

it('一条消息的回复次数用完了，改成主动发', async () => {
  const bot = await receive('C2C_MESSAGE_CREATE', { id: 'm3', timestamp: new Date().toISOString(), author: { id: 'u3', user_openid: 'u3' } });
  refuse = (body) => 'msg_id' in body;
  expect(await bot.sendMessage({ type: 'private', userId: 'u3' }, text)).toMatchObject({ success: true });
  expect(calls.map((c) => c.body.msg_id)).toEqual(['m3', undefined]);
});

it('很久没来过的群和频道也发得到', async () => {
  const bot = await receive('C2C_MESSAGE_CREATE', { id: 'm4', author: { id: 'u4', user_openid: 'u4' } });
  await bot.sendMessage({ type: 'group', groupId: 'ABC123' }, text);
  await bot.sendMessage({ type: 'group', groupId: '12345' }, text);
  expect(calls.map((c) => c.path)).toEqual(['/v2/groups/ABC123/messages', '/channels/12345/messages']);
});
