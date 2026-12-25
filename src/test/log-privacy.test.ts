import { afterEach, expect, it, vi } from 'vitest';
import { eventIdForLog, pathForLog } from '@/lib/shared/log-privacy';
import type { BotEvent } from '@/types';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('事件编号里拼着的发送人和群编号换掉，其余留着用来查问题', () => {
  const id = (id: string, userId: string, groupId?: string) => eventIdForLog({ id, sender: { userId }, groupId } as unknown as BotEvent);
  expect(id('event:oABC:1700000000:CLICK:menu:', 'oABC')).toBe('event:***:1700000000:CLICK:menu:');
  expect(id('message:group:99:5:1700000000', '42', '99')).toBe('message:group:***:5:1700000000');
  expect(id('message:12345', '3')).toBe('message:12345');
  expect(id('update:7', 'u')).toBe('update:7');
});

it('接口路径里没有用户、群、频道的编号和令牌', () => {
  expect(pathForLog('/v2/users/OPENID/messages')).toBe('/v2/users/***/messages');
  expect(pathForLog('/v2/groups/GROUP/messages')).toBe('/v2/groups/***/messages');
  expect(pathForLog('/guilds/1/members/2')).toBe('/guilds/***/members/***');
  expect(pathForLog('/guilds/1/members?limit=100')).toBe('/guilds/***/members?limit=100');
  expect(pathForLog('/webhooks/app/TOKEN/messages/@original')).toBe('/webhooks/app/***/messages/@original');
});

it('Upstash 拒绝时，错误里不带会话编号和内容', async () => {
  vi.stubEnv('KV_REST_API_URL', 'https://kv.test');
  vi.stubEnv('KV_REST_API_TOKEN', 't');
  vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR max daily request limit exceeded' }, { status: 400 }));
  const { getKvRedis, resetKvForTests } = await import('@/lib/kv/kv-runtime');
  resetKvForTests();
  const error = (await getKvRedis().set('chat:oABC', '我的秘密').catch((e: unknown) => e)) as Error;
  resetKvForTests();
  expect(error.message).toContain('max daily request limit exceeded');
  expect(`${error.message}${error.stack}`).not.toMatch(/oABC|我的秘密/);
});
