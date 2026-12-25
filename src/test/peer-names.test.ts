import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageEvent } from '@/types';

/** 会话里显示的名称和头像 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-peer-names-'));
const OPENID = 'oABC0123456789abcdefghijkl46O1';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const state = vi.hoisted(() => ({ user: { id: 'alice', permissions: ['bots:read', 'bots:update'] as string[] }, locale: 'zh-CN' }));

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: state.user }) }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => state.locale }));
const safeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/net/safe-fetch', () => ({ safeFetch }));

let flows: typeof import('@/lib/webhook/process-webhook-flows');
let names: typeof import('@/lib/chat/peer-name');
let threads: typeof import('@/lib/chat/threads');

const say = (platform: string, sender: Partial<MessageEvent['sender']> & { userId: string }, group?: { groupId: string; groupName?: string }) => {
  const event = {
    id: crypto.randomUUID(), messageId: crypto.randomUUID(), type: 'message', subType: group ? 'group' : 'private', platform, botId: platform,
    timestamp: Date.now(), sender: { role: 'normal', ...sender }, content: [{ type: 'text', data: { text: '你好' } }], rawContent: '你好', ...group,
  } as MessageEvent;
  return flows.cacheWebhookChatDirectory({ platform, botId: platform, event }).then(() => event);
};
const look = async (platform: string, id: string, type: 'contact' | 'group' = 'contact') =>
  (await names.lookOfPeers({ id: platform, platform }, [{ type, id }])).get(`${type}:${id}`)!;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  const { db } = await import('@/lib/data-layer');
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  const data = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']);
  }
  for (const platform of ['telegram', 'discord', 'qq', 'wechat_mp']) {
    await data.saveBot({ id: platform, platform, name: platform, enabled: true, config: { accessToken: 'secret-token', appId: 'a', appSecret: 'b' }, ownerId: 'alice', createdAt: 1, updatedAt: 1 });
  }
  flows = await import('@/lib/webhook/process-webhook-flows');
  names = await import('@/lib/chat/peer-name');
  threads = await import('@/lib/chat/threads');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  state.user = { id: 'alice', permissions: ['bots:read', 'bots:update'] };
  state.locale = 'zh-CN';
  safeFetch.mockReset();
  vi.restoreAllMocks();
});

describe('名称', () => {
  it('公众号不给名字时用代称，不显示整串编号', async () => {
    const event = await say('wechat_mp', { userId: OPENID });
    await flows.appendInboundChatUserMessage(event);
    expect(await look('wechat_mp', OPENID)).toEqual({ name: '微信用户 · 46O1', unnamed: true, nick: '', avatar: null });
    const [thread] = await threads.listThreads({ id: 'wechat_mp', platform: 'wechat_mp' });
    expect(thread).toMatchObject({ id: OPENID, name: '微信用户 · 46O1', unnamed: true, avatar: null });
    expect(await threads.listThreads({ id: 'wechat_mp', platform: 'wechat_mp' }, '46o1')).toHaveLength(1);
    expect(await threads.listThreads({ id: 'wechat_mp', platform: 'wechat_mp' }, OPENID)).toHaveLength(1);
    // 发给对方的话里不能出现代称
    expect(await names.platformName({ id: 'wechat_mp', platform: 'wechat_mp' }, OPENID)).toBe('');
    state.locale = 'en';
    expect((await look('wechat_mp', OPENID)).name).toBe('WeChat user · 46O1');
  });

  it('末四位跳过下划线和横线，全是符号时才照原样', async () => {
    expect((await look('wechat_mp', 'oABC0123x-9T_EmE')).name).toBe('微信用户 · TEmE');
    const { tailOf } = await import('@/lib/chat/peer-tail');
    expect([tailOf('12_-'), tailOf('-100123'), tailOf('____')]).toEqual(['12', '0123', '____']);
  });

  it('Telegram 显示全名，回复里仍称呼名', async () => {
    const { TelegramAdapter } = await import('@/adapters/telegram/adapter');
    const event = (await new TelegramAdapter().parseEvent('telegram', {
      update_id: 1,
      message: { message_id: 1, date: 1, text: 'hi', chat: { id: 7, type: 'private' }, from: { id: 7, is_bot: false, first_name: 'Ada', last_name: 'Li' } },
    } as never, {})) as MessageEvent;
    expect(event.sender).toMatchObject({ nickname: 'Ada', fullName: 'Ada Li' });
    await flows.cacheWebhookChatDirectory({ platform: 'telegram', botId: 'telegram', event });
    expect(await look('telegram', '7')).toMatchObject({ name: 'Ada Li', unnamed: false });
  });

  it('后来的消息没带名字和头像时，保留以前的', async () => {
    const group = { groupId: 'G1234', groupName: '客户群' };
    await say('qq', { userId: 'U5678', nickname: '小王', avatar: 'https://q.example/1' }, group);
    await say('qq', { userId: 'U5678' }, { groupId: 'G1234' });
    expect(await look('qq', 'U5678')).toEqual({ name: '小王', unnamed: false, nick: '小王', avatar: 'https://q.example/1' });
    expect((await look('qq', 'G1234', 'group')).name).toBe('客户群');
    expect((await look('qq', 'G9999', 'group')).name).toBe('QQ 群 · 9999');
  });

  it('QQ 私聊向平台查一次名字和头像，一天不再查', async () => {
    const getUserDetail = vi.fn(async (id: string) => ({ id, name: '小李', avatar: 'https://q.example/2', role: 'normal' as const }));
    const bot = { id: 'qq', platform: 'qq', getUserDetail } as never;
    const event = await say('qq', { userId: 'Q0001' });
    await flows.lookUpSender(bot, event);
    await flows.lookUpSender(bot, event);
    expect(getUserDetail).toHaveBeenCalledTimes(1);
    expect(await look('qq', 'Q0001')).toEqual({ name: '小李', unnamed: false, nick: '小李', avatar: 'https://q.example/2' });
  });

  it('Discord 带上显示名和头像地址', async () => {
    const { DiscordAdapter } = await import('@/adapters/discord/adapter');
    const event = (await new DiscordAdapter().parseEvent('discord', {
      id: '1', type: 2, channel_id: 'C1', channel: { id: 'C1', name: 'support' }, guild_id: 'S1', data: { type: 1, name: 'ask' },
      member: { user: { id: '99', username: 'ada_li', global_name: 'Ada', avatar: 'abc' } },
    } as never, {})) as MessageEvent;
    expect(event).toMatchObject({ groupName: 'support', sender: { nickname: 'ada_li', fullName: 'Ada', avatar: 'https://cdn.discordapp.com/avatars/99/abc.png?size=128' } });
  });
});

describe('头像接口', () => {
  const get = async (platform: string, id: string) => {
    const { GET } = await import('@/app/api/chat/avatar/route');
    return GET(new NextRequest(`http://test.local/api/chat/avatar?${new URLSearchParams({ bot_id: platform, peer_type: 'contact', peer_id: id })}`));
  };

  it('由服务器代取存下的地址，只在本人浏览器里缓存', async () => {
    await say('qq', { userId: 'U1', nickname: '小王', avatar: 'https://q.example/3' });
    safeFetch.mockResolvedValue(new Response(PNG));
    const res = await get('qq', 'U1');
    expect(safeFetch.mock.calls[0][0]).toBe('https://q.example/3');
    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'image/png', 'private, max-age=86400']);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
  });

  it('不是图片的内容不转给浏览器', async () => {
    await say('qq', { userId: 'U2', nickname: '小王', avatar: 'https://q.example/4' });
    safeFetch.mockResolvedValue(new Response('<svg onload=alert(1)>', { headers: { 'content-type': 'image/svg+xml' } }));
    expect((await get('qq', 'U2')).status).toBe(204);
  });

  it('Telegram 向平台取，密钥不出现在页面能看到的地方', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/getChat')) return Response.json({ ok: true, result: { photo: { small_file_id: 'f1' } } });
      if (String(url).endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'photos/1.jpg' } });
      return new Response(PNG);
    });
    const res = await get('telegram', '7');
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toContain('/file/botsecret-token/photos/1.jpg');
    expect(JSON.stringify([...res.headers])).not.toContain('secret-token');
    const [thread] = await threads.listThreads({ id: 'telegram', platform: 'telegram' });
    expect(thread?.avatar ?? '').not.toContain('secret-token');
  });

  it('别人的机器人取不到', async () => {
    state.user = { id: 'bob', permissions: ['bots:read'] };
    expect((await get('qq', 'U1')).status).toBeGreaterThanOrEqual(403);
    expect(safeFetch).not.toHaveBeenCalled();
  });
});
