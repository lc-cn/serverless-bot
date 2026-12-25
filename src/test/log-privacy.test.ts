import { afterEach, expect, it, vi } from 'vitest';
import { errorForLog, eventIdForLog, pathForLog, withoutValues } from '@/lib/shared/log-privacy';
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
  const satori = { id: 'message-created:p:guild:77:m1', sender: { userId: 'u' }, raw: { __satori: { channelId: 'guild:77' } } };
  expect(eventIdForLog(satori as unknown as BotEvent)).toBe('message-created:p:***:m1');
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

it('出错的说明里没有原文，留下原因、状态码和调用位置', () => {
  let parse: unknown;
  try {
    JSON.parse('我的秘密\n    at 我的"秘密"');
  } catch (e) {
    parse = e;
  }
  expect(errorForLog(parse)).toMatch(/^SyntaxError: Unexpected token/);
  expect(errorForLog(parse)).toContain('log-privacy.test.ts');
  expect(errorForLog(parse)).not.toContain('秘密');
  const echoed = errorForLog(new Error("flow f-1: Job 'n' failed: Step 's' failed: HTTP 500: x\n    at 我的秘密:1:2\nok"));
  expect(echoed).toMatch(/^Error: flow f-1: Job 'n' failed: Step 's' failed: HTTP 500\n/);
  expect(echoed).toContain('log-privacy.test.ts');
  expect(echoed).not.toContain('秘密');
  expect(errorForLog('HTTP 502: 我的秘密')).toBe('HTTP 502');
  expect(errorForLog('QQ API error: 400 {"message":"oABC"}')).toBe('QQ API error: 400');
  for (const said of ['秘密 HTTP 200', '秘密 error: 400 x', `it's "秘密" HTTP 200`, '秘密'.repeat(500)]) {
    const reason = `Unexpected token '${said[0]}', "${said}" is not valid JSON`;
    expect(errorForLog(`Job 'n' failed: Step 's' failed: ${reason}`)).toBe("Job 'n' failed: Step 's' failed: Unexpected token ***");
    expect(errorForLog(`Headers.append: "${said}" is an invalid header value.`)).toBe('Headers.append: ***');
    expect(errorForLog(`Job 'n' failed: HTTP 502: it's ${said}`)).toBe("Job 'n' failed: HTTP 502");
  }
  expect(errorForLog('call_api: timeout after 5000ms')).toBe('call_api: timeout after 5000ms');
  expect(errorForLog(undefined)).toBeUndefined();
});

it('MySQL 的错误不带写入的值，错误码不变', () => {
  const clean = (message: string) => withoutValues(Object.assign(new Error(message), { code: 'X', sqlMessage: message })) as Error & { code: string };
  const dup = clean("Duplicate entry 'b-oABC' for key 'contacts.PRIMARY'");
  expect(dup).toMatchObject({ message: "Duplicate entry '***' for key 'contacts.PRIMARY'", sqlMessage: "Duplicate entry '***' for key 'contacts.PRIMARY'", code: 'X' });
  expect(dup.stack).not.toContain('oABC');
  expect(clean("Incorrect string value: '\\xF0' for column 'text' at row 1").message).toBe("Incorrect string value: '***' for column 'text' at row 1");
  expect(clean("Truncated incorrect DOUBLE value: 'oABC'").message).toBe("Truncated incorrect DOUBLE value: '***'");
  expect(clean("Unknown column 'a' in 'field list'").message).toBe("Unknown column 'a' in 'field list'");
});
