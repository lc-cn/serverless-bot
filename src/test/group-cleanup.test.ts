import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLEANUP_DEFAULTS, type CleanupSettings } from '@/lib/groups/cleanup-settings';
import type { MessageEvent } from '@/types';

/** 清理违规：平台送来什么样的消息、机器人在平台上做了什么。适配器、数据库和流水线都是真的，只有平台的接口是假的 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-cleanup-'));
const state = vi.hoisted(() => ({ user: 'owner', work: [] as Promise<unknown>[] }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: Promise<unknown> | (() => unknown)) => void state.work.push(Promise.resolve(typeof work === 'function' ? work() : work)),
}));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: state.user, permissions: ['bots:read', 'bots:create', 'bots:update', 'bots:delete'] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/http/platform-fetch', () => ({
  platformFetch: async (url: string, init?: RequestInit) => {
    if (url.includes('getAppAccessToken')) return Response.json({ access_token: 'a', expires_in: 7200 });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const method = url.includes('telegram') ? url.split('/').pop()! : `${init?.method} ${new URL(url).pathname.replace(/^\/api\/v\d+/, '')}`;
    calls.push({ method, body });
    const failed = refuse(method, body);
    if (failed) return Response.json({ ok: false, error_code: 400, description: failed, message: failed }, { status: 400 });
    if (!url.includes('telegram')) return Response.json(answer(method) ?? { id: 'sent' });
    return Response.json({ ok: true, result: answer(method) ?? (method === 'getChatAdministrators' ? [{ status: 'creator', user: { id: 1 } }] : method === 'getChatMember' ? { status: 'member', user: { id: 7, first_name: '小李' } } : { message_id: 9 }) });
  },
}));

const TG = -100;
const GROUP = String(TG);
type Call = { method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let answer: (method: string) => unknown = () => undefined;
let refuse: (method: string, body: Record<string, unknown>) => string | undefined = () => undefined;
let db: typeof import('@/lib/data-layer').db;
/** 每个用例用新的机器人，内存里的次数互不影响 */
let BOT = '';
let n = 0;

const config = (id: string, platform: string) => ({ id, name: '小管家', platform, enabled: true, config: { accessToken: '9:x', token: '9:x', appId: 'i', appSecret: 's', receive: 'socket' }, ownerId: 'owner', createdAt: 1, updatedAt: 1 });
async function newBot(platform: string) {
  BOT = `bot-${platform}-${++n}`;
  const { saveBot } = await import('@/lib/persistence/data');
  await saveBot(config(BOT, platform));
  await (await import('@/lib/bots/bot-settings')).updateBotSettings(BOT, (old) => ({ ...old, notifyTo: { type: 'private', id: '1', name: '老板' } }));
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  for (const id of ['owner', 'stranger']) await db.execute('INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [id, `${id}@test.local`, id, '2026-01-01', '2026-01-01']);
  await import('@/adapters');
});
beforeEach(async () => {
  for (const x of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(console, x).mockImplementation(() => {});
  state.user = 'owner';
  state.work = [];
  calls = [];
  answer = () => undefined;
  refuse = () => undefined;
  await newBot('telegram');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const adapterOf = async () => (await import('@/core')).adapterRegistry.get(BOT.split('-')[1])!;
const liveBot = async () => (await adapterOf()).getOrCreateBot(config(BOT, BOT.split('-')[1]));
/** 平台原样的消息，走完解析、记下群和整条流水线 */
async function receive(raw: unknown) {
  const event = (await (await adapterOf()).parseEvent(BOT, raw, {})) as MessageEvent;
  const bot = await liveBot();
  await (await import('@/lib/groups/communities')).noteCommunity(bot, event);
  const { runWebhookFlowPipeline } = await import('@/lib/webhook/process-webhook-flows');
  await runWebhookFlowPipeline({ platform: event.platform, botId: BOT, event, bot, traceId: 't' });
  await Promise.all(state.work);
  return event;
}
let id = 0;
const START = Math.floor(Date.now() / 1000);
/** seconds：第几秒说的 */
const tg = (message: object, seconds = 0, key = 'message') => ({ update_id: ++id, [key]: { message_id: ++id, date: START + seconds, chat: { id: TG, type: 'supergroup', title: '客户群' }, from: { id: 7, first_name: '小李', is_bot: false }, ...message } });
const say = (text: string, seconds = 0, more: object = {}) => receive(tg({ text, ...more }, seconds));
const open = async (patch: Partial<CleanupSettings> = {}) => (await import('@/lib/groups/settings')).saveGroupSettings(BOT, '', 'cleanup', { enabled: true, ...patch });
/** 打开并且已经正式开始 */
async function openLive(patch: Partial<CleanupSettings> = {}, community = GROUP) {
  await open(patch);
  await db.execute('INSERT INTO communities (bot_id, community_id, name, active, trial_since, live_at, created_at) VALUES (?, ?, ?, 1, 1, 2, 1)', [BOT, community, '客户群']);
}
const rows = () => db.query<Record<string, unknown>>('SELECT * FROM community_actions WHERE bot_id = ? ORDER BY at, id', [BOT]);
const stored = async () => (await db.query<{ content: string }>("SELECT content FROM messages WHERE bot_id = ? AND role = 'user' ORDER BY created_at, id", [BOT])).map((r) => r.content);
const did = (method: string) => calls.filter((c) => c.method === method);
const inGroup = () => did('sendMessage').filter((c) => String(c.body.chat_id) === GROUP).map((c) => String(c.body.text));
const toOwner = () => did('sendMessage').filter((c) => String(c.body.chat_id) === '1').map((c) => String(c.body.text));
const mutes = () => did('restrictChatMember').map((c) => (c.body.until_date ? Math.round(((c.body.until_date as number) * 1000 - Date.now()) / 60_000) : 0));

describe('看得出违规', () => {
  const hitOf = async (message: object, patch: Partial<CleanupSettings> = {}) => {
    const { spokenIn } = await import('@/lib/groups/spoken');
    const { contentHit } = await import('@/lib/groups/rules');
    const event = (await (await adapterOf()).parseEvent(BOT, tg(message), {})) as MessageEvent;
    return contentHit(spokenIn(event), { ...CLEANUP_DEFAULTS, enabled: true, words: ['加微信', 'badword'], sites: ['ok.com'], ...patch })?.rule;
  };

  it('换了写法的网址、藏在文字和按钮下面的网址', async () => {
    for (const text of ['看 https://evil.com/a', 'evil．com', 'e\u200Bvil.com', 'ev**il**.com', 't.me/joinchat']) expect(await hitOf({ text }), text).toBe('link');
    for (const text of ['evil。cn', '进 evil . cn 看', 'evil[.]cn', 'evil(.)com', '1.2.3.4:8080', 'https://evil.run', 'evil.world/a', 'www.evil.so', 'a.evil.world', 'v66.vip 注册', 'v8.com', '18.99.vip', '1.88.com']) expect(await hitOf({ text }), text).toBe('link');
    expect(await hitOf({ text: '点这里', entities: [{ type: 'text_link', offset: 0, length: 3, url: 'https://evil.com' }] })).toBe('link');
    expect(await hitOf({ text: '点这里', entities: [{ type: 'text_link', offset: 0, length: 3, url: 'tg://resolve?domain=evil' }] })).toBe('link');
    const clickable = (text: string) => hitOf({ text: `👍 看 ${text}`, entities: [{ type: 'url', offset: 5, length: text.length }] }, { sites: ['ok.casino'] });
    for (const x of ['lucky.casino', 'free.games/x', 'a.loan']) expect(await clickable(x), x).toBe('link');
    for (const x of ['www.ok.casino/a', 'README.md', 'main.py', 'test.sh', 'ok.so', 'hello.world']) expect(await clickable(x), x).toBeUndefined();
    expect(await hitOf({ text: '好消息', reply_markup: { inline_keyboard: [[{ text: '领取', url: 'https://evil.com' }]] } })).toBe('link');
    expect(await hitOf({ photo: [{ file_id: 'p' }], caption: '进群 evil.com' })).toBe('link');
    expect(await hitOf({ poll: { question: '去不去 evil.com', options: [{ text: '去' }] } })).toBe('link');
  });

  it('违禁词夹空格、零宽字符、全角也算', async () => {
    for (const text of ['加 微 信', '加\u200B微信', 'ＢＡＤｗｏｒｄ', 'ba**dwo**rd']) expect(await hitOf({ text }), text).toBe('word');
    expect(await hitOf({ document: { file_id: 'd', file_name: '加微信领资料.pdf' } })).toBe('word');
  });

  it('违禁词中间夹标点、表情、换行也算；断成两句的不算', async () => {
    const words = { words: ['赌博', '刷单'] };
    for (const text of ['赌.博', '赌——博', '赌🎲博', '赌❤️博', '刷(单)', '刷丶单', '赌\n博', '快来\n赌\n\n博', '赌 . 博', '赌-博']) expect(await hitOf({ text }, words), text).toBe('word');
    expect(await hitOf({ caption: '我们来打赌', document: { file_id: 'd', file_name: '博物馆.pdf' } }, words)).toBeUndefined();
    for (const text of ['不赌，博客更新了', '我不赌。博物馆几点开门', '别刷！单子在这', '今天去打赌\n博物馆明天开', '打赌、博弈都不行', '别刷（单子在这）', '我不赌～博物馆见']) expect(await hitOf({ text }, words), text).toBeUndefined();
  });

  it('故意写得很怪的长消息也很快看完', async () => {
    const { contentHit } = await import('@/lib/groups/rules');
    const rules = { ...CLEANUP_DEFAULTS, enabled: true, words: ['赌博'] };
    const parts = ['\uFEFF', '\u200B', '\uFE0F', ' ', '\u3000', '\n', '\t', '丶', '赌\n', '赌', '🎲', '-', '。', '. ', '.', '(', '( ', '（赌', '[.', ' .', ' 。', 'a.', 'v1.', '1.', '1.1.1.1:', '1.1.1.1/a', 'ab。', '*', '://', 'www.', '赌\uFEFF'];
    for (const start of ['赌', 'ab', '(', '1.1.1.1', 'v1']) {
      for (const x of parts) {
        const from = performance.now();
        contentHit({ text: `${start}${x.repeat(Math.ceil(4000 / x.length))}x` }, rules);
        expect(performance.now() - from, JSON.stringify([start, x])).toBeLessThan(500);
      }
    }
  }, 30_000);

  it('像网址的文件名、没空格的英文和版本号不算', async () => {
    for (const text of ['看下 test.sh 和 run.sh', 'Dr.Wang 说要休息', 'ok.so 我们走吧', 'hello.world', 'v1.0.cc', '我用 iPhone。好用', '我用的是iOS。Top 级别的', '学 ASP。NET', '服务器 120.55.1.2:22 连不上', '8.8.8.8:53', '本地 192.168.1.1:8080 打不开', '1.2.3.4 是谁', 'I bought it. Net result', '用 .net 写的']) expect(await hitOf({ text }), text).toBeUndefined();
  });

  it('平常的话、放行的网站、文件名、提到的人的名字、引用的话不算', async () => {
    for (const text of ['明天 3.5 折', '看说明.txt', 'https://ok.com/a 和 www.ok.com', '我加了微信群', '@evil 在吗']) expect(await hitOf({ text }), text).toBeUndefined();
    expect(await hitOf({ document: { file_id: 'd', file_name: 'setup.app' } })).toBeUndefined();
    expect(await hitOf({ text: '你好 我的 evil.com', entities: [{ type: 'text_mention', offset: 3, length: 11, user: { id: 8 } }] })).toBeUndefined();
    expect(await hitOf({ text: '小王', entities: [{ type: 'text_link', offset: 0, length: 2, url: 'tg://user?id=8' }] })).toBeUndefined();
    expect(await hitOf({ text: '这是广告吧', reply_to_message: { message_id: 1, date: 1, chat: { id: TG }, text: 'https://evil.com 加微信' } })).toBeUndefined();
  });
});

describe('正式开始以后', () => {
  it('第 1 次删掉并提醒，第 2 次禁言 10 分钟，第 3 次禁言 1 天并通知主人；违规的不存', async () => {
    await openLive();
    await say('好东西 https://evil.com');
    expect(did('deleteMessage')).toHaveLength(1);
    expect(mutes()).toEqual([]);
    expect(inGroup()).toHaveLength(1);
    expect(inGroup()[0]).toMatch(/^@小李 .*已删除.*再犯会禁言.*弄错了请联系群主/);
    expect(inGroup()[0]).not.toContain('evil');
    expect(await stored()).toEqual([]);

    const again = () => db.execute('UPDATE community_members SET last_strike_at = last_strike_at - 61000 WHERE bot_id = ?', [BOT]);
    await again();
    await say('https://evil.com', 70);
    expect(mutes()).toEqual([10]);
    expect(toOwner()).toEqual([]);
    await again();
    await say('https://evil.com', 140);
    expect(mutes()).toEqual([10, 24 * 60]);
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toContain('第 3 次违规');
    expect(did('banChatMember')).toEqual([]);
    expect((await rows()).map((r) => [r.rule, r.delete_result, r.mute_result, Number(r.counted), Number(r.trial)])).toEqual([['link', 'ok', null, 1, 0], ['link', 'ok', 'ok', 1, 0], ['link', 'ok', 'ok', 1, 0]]);
    // 只删没禁言的每分钟最多说一条，禁言的每次都说
    expect(inGroup().map((x) => /禁言 (\d+ \S+?)。/.exec(x)?.[1])).toEqual([undefined, '10 分钟', '1 天']);
  });

  it('一分钟内连发算一次，满 5 条马上禁言 10 分钟，之后不重复禁言', async () => {
    await openLive();
    for (let i = 0; i < 4; i++) await say(`https://evil.com/${i}`, i);
    expect(mutes()).toEqual([]);
    for (let i = 4; i < 7; i++) await say(`https://evil.com/${i}`, i);
    expect(mutes()).toEqual([10]);
    expect(did('deleteMessage')).toHaveLength(7);
    expect((await db.query('SELECT strikes FROM community_members WHERE bot_id = ?', [BOT]))[0]).toEqual({ strikes: 1 });
  });

  it('同时涌来一波广告，也只加一次；提醒一次，禁言时再说一次', async () => {
    await openLive();
    await Promise.all(Array.from({ length: 6 }, (_, i) => say(`https://evil.com/${i}`, 0)));
    expect(did('deleteMessage')).toHaveLength(6);
    expect(mutes()).toEqual([10]);
    expect(inGroup()).toHaveLength(2);
    expect((await rows()).filter((r) => Number(r.counted))).toHaveLength(1);
  });

  it('短的禁言比长的晚办完，再补一次长的', async () => {
    const { muteLongest } = await import('@/lib/groups/guard');
    const landed: number[] = [];
    const bot = { tryMute: async (_chat: string, _user: string, seconds?: number) => {
      await new Promise((done) => setTimeout(done, seconds === 600 ? 20 : 1));
      landed.push(seconds!);
      return { ok: true as const };
    } };
    await Promise.all([600, 86400].map((x) => muteLongest(bot, GROUP, '7', `${BOT}-mute`, x)));
    expect(landed).toEqual([86400, 600, 86400]);
    await muteLongest(bot, GROUP, '7', `${BOT}-mute`, 600);
    expect(landed.at(-1)).toBe(600);
  });

  it('只删没禁言的，每个人一分钟说一次、一个群最多三次；被禁言的每次都说', async () => {
    await openLive({ mute1: 0, mute2: 600 });
    const from = (who: number) => ({ from: { id: who, first_name: `人${who}`, is_bot: false } });
    const { addStrike } = await import('@/lib/groups/members');
    await addStrike({ botId: BOT, communityId: GROUP, userId: '8' });
    await db.execute('UPDATE community_members SET last_strike_at = ? WHERE bot_id = ?', [Date.now() - 2 * 60_000, BOT]);
    await say('https://evil.com');
    await say('https://evil.com', 1);
    expect(inGroup()).toHaveLength(1);
    for (const who of [9, 10, 11, 12]) await say('https://evil.com', 1, from(who));
    expect(inGroup()).toHaveLength(3);
    await say('https://evil.com', 2, from(8));
    expect(inGroup()).toHaveLength(4);
    expect(inGroup()[3]).toMatch(/人8 .*禁言 10 分钟/);
  });

  it('平台把同一条推送两次，只处罚一次，两次都当违规', async () => {
    await openLive();
    const raw = tg({ text: 'https://evil.com' });
    await Promise.all([receive(raw), receive(raw)]);
    await receive(raw);
    expect(did('deleteMessage')).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
    expect(await stored()).toEqual([]);
  });

  it('先发后改成广告的也删；原来只记录过的，改成广告后照样删', async () => {
    await openLive();
    const edit = (message_id: number) => tg({ text: 'https://evil.com', edit_date: START + 5, message_id }, 0, 'edited_message');
    const raw = tg({ text: '大家好' });
    await receive(raw);
    expect(did('deleteMessage')).toHaveLength(0);
    await receive(edit((raw.message as { message_id: number }).message_id));
    expect(did('deleteMessage')).toHaveLength(1);

    const { claimAction } = await import('@/lib/groups/actions');
    await claimAction({ botId: BOT, communityId: GROUP, userId: '7', messageId: '777', rule: 'link', trial: true, excerpt: '' });
    await receive(edit(777));
    expect(did('deleteMessage')).toHaveLength(2);
    expect(did('deleteMessage')[1].body.message_id).toBe(777);
  });

  it('群主、管理员、信任的人、匿名管理员和频道转来的都不动', async () => {
    await openLive();
    answer = (m) => (m === 'getChatAdministrators' ? [{ status: 'creator', user: { id: 1 } }, { status: 'administrator', user: { id: 2 } }] : undefined);
    const from = (who: number) => ({ from: { id: who, first_name: 'x', is_bot: false } });
    await say('https://evil.com', 0, from(1));
    await say('https://evil.com', 0, from(2));
    await say('https://evil.com', 0, { sender_chat: { id: TG, type: 'supergroup' } });
    await say('https://evil.com', 0, { sender_chat: { id: -5, type: 'channel' }, is_automatic_forward: true });
    await (await import('@/lib/groups/members')).setTrusted({ botId: BOT, communityId: GROUP, userId: '3' }, true);
    await say('https://evil.com', 0, from(3));
    expect(did('deleteMessage')).toEqual([]);
    expect(await rows()).toEqual([]);
    expect(await stored()).toHaveLength(5);
  });

  it('刚升为管理员、名单还没更新的，处罚前再问一次', async () => {
    await openLive();
    answer = (m) => (m === 'getChatMember' ? { status: 'administrator', user: { id: 7, first_name: '小李' } } : undefined);
    await say('https://evil.com');
    expect(did('deleteMessage')).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('查不到身份只记录，不处罚，不算试运行的命中', async () => {
    await openLive();
    refuse = (m) => (m === 'getChatAdministrators' ? 'Bad Request' : undefined);
    await say('https://evil.com');
    expect(did('deleteMessage')).toEqual([]);
    expect(await rows()).toMatchObject([{ delete_result: 'role_unknown', trial: 1 }]);
    expect(await stored()).toHaveLength(1);
  });

  it('删不掉时说清楚，让他自己删，并告诉主人少了权限', async () => {
    await openLive();
    refuse = (m) => (m === 'deleteMessage' ? "Bad Request: message can't be deleted: not enough rights" : undefined);
    answer = (m) => (m === 'getChat' ? { type: 'supergroup' } : undefined);
    await say('https://evil.com');
    await Promise.all(state.work);
    expect(inGroup()[0]).toContain('请自己删掉');
    expect((await rows())[0].delete_result).toBe('no_permission');
    expect(toOwner().join()).toContain('删除别人的消息');
  });

  it('处罚到一半出错，也不会去回答这条广告', async () => {
    await openLive();
    const real = db.execute.bind(db);
    const spy = vi.spyOn(db, 'execute').mockImplementation(async (sql, values) => {
      if (sql.includes('strikes = CASE')) throw new Error('断了');
      return real(sql, values);
    });
    await say('https://evil.com');
    spy.mockRestore();
    expect(did('deleteMessage')).toHaveLength(1);
    expect(await stored()).toEqual([]);
  });

  it('名字像广告的不在群里念', async () => {
    await openLive();
    await say('https://evil.com', 0, { from: { id: 7, first_name: '加微信 abc12345', is_bot: false } });
    expect(inGroup()[0]).not.toContain('加微信');
    expect(inGroup()[0]).toContain('刚才发消息的群友');
  });

  it('自动回复关着也照样清理；卡片关着就不管', async () => {
    await openLive();
    await (await import('@/lib/bots/bot-settings')).setBotPaused(BOT, true);
    await say('https://evil.com');
    expect(did('deleteMessage')).toHaveLength(1);
    await open({ enabled: false });
    await say('https://evil.com', 1);
    expect(did('deleteMessage')).toHaveLength(1);
  });

  it('主人选了每次都不禁言，就只删', async () => {
    await openLive({ mute1: 0, mute2: 0, mute3: 0 });
    for (let i = 0; i < 6; i++) await say(`https://evil.com/${i}`, i);
    expect(did('deleteMessage')).toHaveLength(6);
    expect(mutes()).toEqual([]);
  });
});

describe('刷屏', () => {
  it('10 秒内 8 条：这一串都删；说得慢的不算', async () => {
    await openLive();
    for (let i = 0; i < 12; i++) await say(`第 ${i} 句`, i * 2);
    expect(did('deleteMessage')).toEqual([]);
    for (let i = 0; i < 8; i++) await say(`快 ${i}`, 100 + i);
    expect(did('deleteMessage')).toHaveLength(8);
    // 前 7 条当时已经存下了，也一起去掉
    expect((await stored()).filter((x) => x.includes('快'))).toEqual([]);
    expect(await stored()).toHaveLength(12);
    expect((await rows()).map((r) => r.rule)).toEqual(['flood']);
  });

  it('同一段话发 3 遍算，“哈哈”发 3 遍不算', async () => {
    await openLive();
    for (let i = 0; i < 3; i++) await say('哈哈', i * 5);
    expect(await rows()).toEqual([]);
    for (let i = 0; i < 3; i++) await say('招聘兼职日结三百包吃住快来', 20 + i * 15);
    expect(did('deleteMessage')).toHaveLength(3);
  });

  it('一组图片算一条；其中一张违规，整组都删，只算一次', async () => {
    await openLive();
    const photo = (i: number, more = {}) => receive(tg({ photo: [{ file_id: `p${i}` }], media_group_id: 'A', ...more }, 0));
    for (let i = 0; i < 9; i++) await photo(i);
    expect(await stored()).toHaveLength(9);
    expect(await rows()).toEqual([]);
    await photo(9, { caption: 'evil.com' });
    await photo(10);
    expect(did('deleteMessage')).toHaveLength(11);
    expect(await stored()).toEqual([]);
    expect(await rows()).toHaveLength(1);
    expect(mutes()).toEqual([]);
  });
});

describe('新人', () => {
  it('打开后，进群不到一天的不能发图片和链接；不知道什么时候进的不管', async () => {
    await openLive({ newcomers: true, links: false });
    const { noteJoined } = await import('@/lib/groups/members');
    const photo = () => receive(tg({ photo: [{ file_id: 'p' }] }));
    await photo();
    expect(did('deleteMessage')).toEqual([]);
    const who = { botId: BOT, communityId: GROUP, userId: '7' };
    await noteJoined(who, Date.now() - 60_000);
    await photo();
    await say('https://evil.com');
    await say('大家好');
    expect((await rows()).map((r) => r.rule)).toEqual(['newcomer', 'newcomer']);
    await noteJoined(who, Date.now() - 25 * 60 * 60_000);
    await photo();
    expect(await rows()).toHaveLength(2);
  });
});

describe('试运行', () => {
  it('只记录，不删不提醒；记下 3 条告诉主人一次；刷屏一阵只记一条', async () => {
    await open();
    for (let i = 0; i < 10; i++) await say(`快 ${i}`, i);
    expect(await rows()).toHaveLength(1);
    await say('https://evil.com/1', 100);
    expect(toOwner()).toEqual([]);
    await say('https://evil.com/2', 101);
    await say('https://evil.com/3', 102);
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toContain('「客户群」记下 3 条');
    for (const m of ['deleteMessage', 'restrictChatMember']) expect(did(m)).toEqual([]);
    expect(inGroup()).toEqual([]);
    expect(await stored()).toHaveLength(13);
  });

  it('满一天也告诉主人，几个群一起说；关着清理的群不说', async () => {
    const { checkTrials } = await import('@/lib/groups/trial');
    const settings = await import('@/lib/groups/settings');
    await open();
    for (const [c, name] of [['-1', '甲群'], ['-2', '乙群'], ['-3', '关着的']]) await db.execute('INSERT INTO communities (bot_id, community_id, name, active, trial_since, created_at) VALUES (?, ?, ?, 1, ?, 1)', [BOT, c, name, Date.now() - 25 * 60 * 60_000]);
    await settings.saveGroupSettings(BOT, '-3', 'cleanup', { enabled: false });
    const botSettings = await (await import('@/lib/bots/bot-settings')).getBotSettings(BOT);
    await checkTrials(await liveBot(), botSettings);
    await checkTrials(await liveBot(), botSettings, Date.now() + 60 * 60_000);
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toMatch(/甲群[\s\S]*乙群/);
    expect(toOwner()[0]).not.toContain('关着的');
  });

  it('今天通知得够多了，留到以后再说', async () => {
    const { checkTrials } = await import('@/lib/groups/trial');
    const { getKvRedis } = await import('@/lib/data-layer');
    await open();
    await db.execute('INSERT INTO communities (bot_id, community_id, name, active, trial_since, created_at) VALUES (?, ?, ?, 1, ?, 1)', [BOT, '-1', '甲群', Date.now() - 25 * 60 * 60_000]);
    const today = `groups:trial:${BOT}:${Math.floor(Date.now() / 86_400_000)}`;
    await getKvRedis().set(today, 10);
    const botSettings = await (await import('@/lib/bots/bot-settings')).getBotSettings(BOT);
    await checkTrials(await liveBot(), botSettings);
    expect(toOwner()).toEqual([]);
    await getKvRedis().del(today);
    await checkTrials(await liveBot(), botSettings, Date.now() + 60 * 60_000);
    expect(toOwner()).toHaveLength(1);
  });
});

describe('QQ 和 Discord', () => {
  it('QQ：撤回、禁言，用回复提醒；引用别人的广告、提到名字像广告的人不算', async () => {
    await newBot('qq');
    await openLive({}, 'G1');
    const qq = (d: object) => receive({ op: 0, id: `e${++id}`, t: 'GROUP_MESSAGE_CREATE', d: { id: `m${++id}`, group_openid: 'G1', timestamp: new Date().toISOString(), author: { member_openid: 'U1', member_role: 'member', username: '小李' }, ...d } });
    await qq({ content: '', msg_elements: [{ msg_idx: 'x', content: 'https://evil.com' }] });
    await qq({ content: '<@U2> 在吗', mentions: [{ member_openid: 'U2', username: '进 evil.com 领' }] });
    await qq({ content: 'https://evil.com', author: { member_openid: 'U3', member_role: 'admin' } });
    expect(await rows()).toEqual([]);
    for (let i = 0; i < 5; i++) await qq({ content: `https://evil.com/${i}` });
    expect(calls.filter((c) => /^DELETE \/v2\/groups\/G1\/messages\//.test(c.method))).toHaveLength(5);
    expect(calls.filter((c) => c.method.endsWith('/restrict_chat_setting'))).toHaveLength(1);
    const reminders = calls.filter((c) => c.method === 'POST /v2/groups/G1/messages');
    expect(reminders).toHaveLength(2);
    expect(reminders[0].body.msg_id).toBeTruthy();
    await qq({ content: '', ark_data: { ark_name: '分享', fields: { title: '好文章', jump_url: 'https://evil.com/x' } } });
    expect(await rows()).toHaveLength(6);
  });

  it('Discord：按服务器算次数，在原来的频道里删；有管理权限的身份组不动；链接预览加载好不算修改', async () => {
    await newBot('discord');
    await openLive({}, '500');
    answer = (m) => (m === 'GET /guilds/500' ? { id: '500', owner_id: '1', roles: [{ id: '500', permissions: '0' }, { id: '600', permissions: String(1 << 13) }] } : m.startsWith('GET /channels/') ? { id: '9', name: '闲聊', type: 0, guild_id: '500' } : undefined);
    const discord = (d: object, t = 'MESSAGE_CREATE') => receive({ op: 0, t, s: 1, me: '99', d: { id: String(1000 + ++id), type: 0, channel_id: '901', guild_id: '500', timestamp: new Date().toISOString(), author: { id: '7', username: '小李' }, member: { roles: [] }, content: '', ...d } });
    await discord({ content: 'https://evil.com', member: { roles: ['600'] } });
    await discord({ content: '<@8> 你好', mentions: [{ id: '8', username: '来 evil.com 玩' }] });
    expect(await rows()).toEqual([]);
    await discord({ content: '[官网](https://evil.com)' });
    await discord({ id: '4242', channel_id: '902', content: 'ev**il**.com', edited_timestamp: new Date().toISOString() }, 'MESSAGE_UPDATE');
    expect(calls.filter((c) => c.method.startsWith('DELETE ')).map((c) => c.method.split('/')[2])).toEqual(['901', '902']);
    expect(calls.some((c) => c.method === 'DELETE /channels/902/messages/4242')).toBe(true);
    expect((await rows()).map((r) => r.community_id)).toEqual(['500', '500']);
    expect((await db.query('SELECT strikes FROM community_members WHERE bot_id = ?', [BOT]))).toEqual([{ strikes: 1 }]);
  });
});

describe('控制台接口', () => {
  const call = async (path: 'log' | 'action' | 'preview' | 'live' | 'trusted', method: string, body?: unknown, { query = '', action = 'x' } = {}) => {
    const routes = {
      log: () => import('@/app/api/bots/[bot_id]/groups/cleanup/log/route'),
      action: () => import('@/app/api/bots/[bot_id]/groups/cleanup/log/[action_id]/route'),
      preview: () => import('@/app/api/bots/[bot_id]/groups/cleanup/preview/route'),
      live: () => import('@/app/api/bots/[bot_id]/groups/cleanup/live/route'),
      trusted: () => import('@/app/api/bots/[bot_id]/groups/cleanup/trusted/route'),
    };
    const route = (await routes[path]()) as unknown as Record<string, (r: NextRequest, p: { params: Promise<{ bot_id: string; action_id: string }> }) => Promise<Response>>;
    return route[method](new NextRequest(`http://localhost/x${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ bot_id: BOT, action_id: action }) });
  };

  it('别人的机器人都用不了', async () => {
    state.user = 'stranger';
    for (const [path, method] of [['log', 'GET'], ['action', 'POST'], ['preview', 'POST'], ['live', 'PUT'], ['trusted', 'GET'], ['trusted', 'PUT']] as const) expect((await call(path, method, method === 'GET' ? undefined : {})).status, path).toBe(403);
  });

  it('弄错了：解除禁言、扣回次数、信任他、放行那个网站；点两次只算一次', async () => {
    await openLive({ mute1: 600 });
    await say('看 https://good.com/a');
    expect(mutes()).toEqual([10]);
    const { items } = await (await call('log', 'GET')).json();
    expect(items).toMatchObject([{ name: '小李', rule: 'link', excerpt: '看 https://good.com/a', muteResult: 'ok' }]);
    const undo = () => call('action', 'POST', { do: 'undo', trust: true, site: 'good.com' }, { action: items[0].id });
    expect(await (await undo()).json()).toEqual({ unmuted: true });
    expect(mutes()).toEqual([10, 0]);
    expect(await (await undo()).json()).toEqual({ unmuted: null });
    const { getGroupMember } = await import('@/lib/groups/members');
    expect(await getGroupMember({ botId: BOT, communityId: GROUP, userId: '7' })).toMatchObject({ strikes: 0, trusted: true });
    expect((await (await import('@/lib/groups/settings')).getGroupSettings(BOT)).cleanup.sites).toEqual(['good.com']);
    // 在单独一个群的设置里放行的，不影响别的群
    await call('action', 'POST', { do: 'undo', site: 'here.com', here: true }, { action: items[0].id });
    const { getGroupSettings } = await import('@/lib/groups/settings');
    expect((await getGroupSettings(BOT)).cleanup.sites).toEqual(['good.com']);
    expect((await getGroupSettings(BOT, GROUP)).cleanup.sites).toEqual(['good.com', 'here.com']);
  });

  it('弄错了时去掉那个违禁词；上面的近 7 天只数真的处理过、没撤销的', async () => {
    await openLive({ words: ['兼职', '刷单'] });
    await say('有人做兼职吗');
    const { groupsOverview } = await import('@/lib/groups/overview');
    const week = async () => (await groupsOverview((await (await import('@/lib/persistence')).storage.getBot(BOT))!, { paused: false } as never)).week;
    expect(await week()).toEqual([{ communityId: GROUP, deleted: 1, muted: 0, joined: 0, failed: 0, trial: 0 }]);
    const { items } = await (await call('log', 'GET')).json();
    await call('action', 'POST', { do: 'undo', word: '兼职' }, { action: items[0].id });
    expect((await (await import('@/lib/groups/settings')).getGroupSettings(BOT)).cleanup.words).toEqual(['刷单']);
    expect((await week())[0]?.deleted ?? 0).toBe(0);
  });

  it('“常见的广告词”不会删掉平常的话', async () => {
    const { badWord } = await import('@/lib/groups/rules');
    const { splitWords } = await import('@/lib/bots/match-words');
    const words = await Promise.all(['zh-CN', 'en'].map(async (x) => splitWords((await import(`@/messages/${x}.json`)).default.Groups.cleanup.commonWords)));
    for (const text of ['活动今日结束', '这套现在多少钱', '学校举办证书颁发仪式', '我自带单反', '刷单词一百个', '周末做兼职吗', 'I will AirDrop you the photos', 'I was betting on rain']) expect(badWord({ text }, words.flat())).toBeUndefined();
    expect(badWord({ text: '招人，日结工资三百' }, words.flat())).toBe('日结工资');
  });

  it('后来又被禁言过，撤销前一次不会把他放出来', async () => {
    await openLive({ mute1: 600 });
    await say('https://evil.com');
    await db.execute('UPDATE community_members SET last_strike_at = last_strike_at - 61000 WHERE bot_id = ?', [BOT]);
    await new Promise((r) => setTimeout(r, 5));
    await say('https://evil.com', 70);
    const first = (await rows())[0];
    expect(await (await call('action', 'POST', { do: 'undo' }, { action: String(first.id) })).json()).toEqual({ unmuted: null });
    expect(mutes()).not.toContain(0);
  });

  it('移出只在主人点了才做，做不成说出原因', async () => {
    await openLive();
    await say('https://evil.com');
    const action = String((await rows())[0].id);
    expect((await call('action', 'POST', { do: 'remove' }, { action })).status).toBe(200);
    expect(did('banChatMember')[0].body).toMatchObject({ user_id: 7 });
    expect((await (await call('log', 'GET')).json()).items[0]).toMatchObject({ deleteResult: 'ok', muteResult: 'removed' });
    refuse = (m) => (m === 'banChatMember' ? 'Bad Request: user is an administrator of the chat' : undefined);
    const refused = await call('action', 'POST', { do: 'remove' }, { action });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('管理员');
    expect((await call('action', 'POST', { do: 'remove' }, { action: '别人的' })).status).toBe(404);
  });

  it('演示最近的消息，贴一条试；正式开始只管选中的群', async () => {
    await open({ words: ['赌博'] });
    await say('晚上赌博吗');
    await say('正常聊天', 1);
    expect(await (await call('preview', 'POST', {})).json()).toMatchObject({ looked: 2, samples: [{ name: '小李', text: '晚上赌博吗', rule: 'word' }] });
    expect(await (await call('preview', 'POST', { text: '去 evil.com' })).json()).toEqual({ hit: { rule: 'link', found: 'evil.com' } });
    await db.execute('INSERT INTO communities (bot_id, community_id, name, active, trial_since, created_at) VALUES (?, ?, ?, 1, 1, 9e15)', [BOT, '-2', '新群']);
    const { communities } = await (await call('live', 'PUT', { communityIds: [GROUP], live: true })).json();
    expect(communities.map((c: { liveAt: number | null }) => c.liveAt !== null)).toEqual([true, false]);
    expect((await call('live', 'PUT', { communityIds: ['-9'], live: true })).status).toBe(404);
  });

  it('记录一页一页读；加信任的人再去掉', async () => {
    await open();
    for (let i = 0; i < 23; i++) await db.execute('INSERT INTO community_actions (id, bot_id, community_id, user_id, message_id, rule, trial, at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)', [`${BOT}-${i}`, BOT, GROUP, '7', `x${i}`, 'link', 1000 + Math.floor(i / 5)]);
    const first = await (await call('log', 'GET')).json();
    expect(first.items).toHaveLength(20);
    const rest = await (await call('log', 'GET', undefined, { query: `?before=${first.next}&community=${GROUP}` })).json();
    expect(rest.next).toBeNull();
    expect(new Set([...first.items, ...rest.items].map((x: { id: string }) => x.id)).size).toBe(23);
    await db.execute('INSERT INTO communities (bot_id, community_id, name, active, created_at) VALUES (?, ?, ?, 1, 1)', [BOT, GROUP, '客户群']);
    const put = async (on: boolean) => (await (await call('trusted', 'PUT', { communityId: GROUP, userId: '8', name: '小王', on })).json()).trusted;
    expect(await put(true)).toEqual([{ userId: '8', name: '小王' }]);
    expect(await put(false)).toEqual([]);
  });
});
