import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MessageEvent } from '@/types';
import { withDay } from '@/lib/shared/work-hours';

/** 没设过“有事通知我”时怎么找到主人，主人在聊天软件里怎么直接回客人 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-owner-place-'));
const sent: { bot: string; to: string; text: string }[] = [];
let data: typeof import('@/lib/persistence/data');
let db: (typeof import('@/lib/data-layer'))['db'];
let settings: typeof import('@/lib/bots/bot-settings');
let place: typeof import('@/lib/bots/owner-place');
let notice: typeof import('@/lib/bots/owner-notice');
let pass: typeof import('@/lib/chat/answer-from-app');

const ME = { type: 'private' as const, id: '500', name: '店主' };
const bot = async (id: string) => place.botOf((await data.getBot(id))!);
const save = async (id: string, patch: object) => void (await settings.updateBotSettings(id, (old) => ({ ...old, ...patch })));
const where = async (id: string) => {
  const found = await place.ownerPlace(id, await settings.getBotSettings(id));
  return found && `${found.via.id}>${found.to.id}`;
};
/** 主人在 mine 上连了助手 */
const link = async (peerId = '500', agreed: number | null = 2) => {
  const { accountOf } = await import('@/lib/assistant/people');
  await db.execute('INSERT INTO assistant_people (id, bot_id, owner_id, account, peer_id, role, name_enc, timezone, prefs_json, agreed_at, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ['p1', 'mine', 'alice', accountOf((await data.getBot('mine'))!), peerId, 'owner', '', 'UTC', '{}', agreed, 'active', 1]);
  await save('mine', { uses: ['self'] });
};
let n = 0;
const said = (text: string, from = '500') => ({ id: `e${++n}`, type: 'message', subType: 'private', platform: 'telegram', botId: 'mine', timestamp: Date.now(), sender: { userId: from, nickname: '店主' }, content: [{ type: 'text', data: { text } }], raw: {} }) as unknown as MessageEvent;
const waits = async (id: string, peerId: string, name: string) => notice.tellWaiting(await bot(id), await settings.getBotSettings(id), { peerType: 'contact', peerId, name, reason: 'unsure', said: '能开发票吗' }, new Set());

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  data = await import('@/lib/persistence/data');
  await import('@/adapters');
  for (const u of ['alice', 'bob']) await db.execute(`INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('${u}', '${u}@test.local', '${u}', 1, '2026-01-01', '2026-01-01')`);
  const make = (id: string, platform: string, ownerId: string) => data.saveBot({ id, platform, name: id, enabled: true, config: { accessToken: `${id}:t` }, ownerId, createdAt: 1, updatedAt: 1 });
  await make('site', 'web', 'alice');
  await make('mine', 'telegram', 'alice');
  await make('theirs', 'telegram', 'bob');
  settings = await import('@/lib/bots/bot-settings');
  place = await import('@/lib/bots/owner-place');
  notice = await import('@/lib/bots/owner-notice');
  pass = await import('@/lib/chat/answer-from-app');
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  const keep = function (this: { id: string }, target: unknown, message: { data: unknown }[]) {
    const { userId, groupId } = target as { userId?: string; groupId?: string };
    sent.push({ bot: this.id, to: String(userId ?? groupId), text: message.map((s) => (s.data as { text?: string }).text ?? '').join('') });
    return Promise.resolve({ success: true, messageId: String(sent.length) });
  };
  vi.spyOn(TelegramBot.prototype, 'sendMessage').mockImplementation(keep as never);
  vi.spyOn(TelegramBot.prototype, 'reply').mockImplementation(function (this: never, event: MessageEvent, message: never) {
    return (keep as (...a: unknown[]) => never).call(this, { userId: event.sender.userId }, message);
  } as never);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  sent.length = 0;
  await db.execute('DELETE FROM assistant_people');
  await (await import('@/lib/data-layer')).getKvRedis().del('bots:told-about:mine:500');
  for (const id of ['site', 'mine', 'theirs']) await settings.saveBotSettings(id, settings.DEFAULT_BOT_SETTINGS);
});

it('自己发不了的，由主人连过助手的另一个机器人去说；那边选的别人不算，选了不用发就不说', async () => {
  await save('theirs', { notifyTo: { ...ME, id: '900' } });
  expect(await where('site')).toBeNull();
  await save('mine', { notifyTo: { ...ME, id: '999', name: '店员' } });
  expect(await where('mine')).toBe('mine>999');
  expect(await where('site')).toBeNull();
  await save('mine', { notifyTo: null });
  await link();
  expect(await where('site')).toBe('mine>500');
  expect(await where('mine')).toBe('mine>500');
  await save('site', { notifyAuto: false });
  expect(await where('site')).toBeNull();
  await save('site', { notifyAuto: true, notifyUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-1' });
  expect(await where('site')).toBeNull();
  await data.saveBot({ ...(await data.getBot('mine'))!, enabled: false });
  await save('site', { notifyUrl: '' });
  expect(await where('site')).toBeNull();
  await data.saveBot({ ...(await data.getBot('mine'))!, enabled: true });
});

it('连过助手、同意过的账号就是主人', async () => {
  await link('77', null);
  expect(await where('mine')).toBeNull();
  await db.execute("UPDATE assistant_people SET agreed_at = 2 WHERE id = 'p1'");
  expect(await where('mine')).toBe('mine>77');
  expect(await where('site')).toBe('mine>77');
  expect([...(await place.ownersPeers('mine'))]).toEqual(['77']);
  await save('mine', { uses: ['answer'] });
  expect(await where('mine')).toBeNull();
});

it('提醒写明是哪个机器人的客人；发“回复 …”就回给他，机器人只停一小时', async () => {
  await link();
  await settings.pauseChat('site', { peerType: 'contact', peerId: 'v1' }, Date.now() + 24 * 3_600_000);
  await waits('site', 'v1', '访客一');
  expect(sent).toEqual([{ bot: 'mine', to: '500', text: expect.stringMatching(/^来自「site」\n🔔 访客一.*\n能开发票吗\n\n引用这条消息回复，或者发“回复：你要说的话”/) }]);
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('回复 可以开'))).toBe(true);
  expect(sent.at(-1)!.text).toBe('已发给访客一');
  const { getChatStore } = await import('@/lib/persistence');
  const saved = await getChatStore().listMessages({ platform: 'web', botId: 'site', peerId: 'v1', peerType: 'contact' });
  expect(saved.map((m) => m.text)).toContain('可以开');
  expect((await settings.getChatPausedUntil('site', { peerType: 'contact', peerId: 'v1' }))! - Date.now()).toBeLessThanOrEqual(3_600_000);
  // 回完就没有在等的人了，再说话是说给机器人听的
  expect(await pass.passAnswer(mine, said('你好'))).toBe(false);
});

it('直接说的先问发给谁，回数字才发；别人说的不理', async () => {
  await save('mine', { notifyTo: ME });
  await waits('mine', '81', '小明');
  await waits('mine', '82', '小红');
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('回复 可以开', '83'))).toBe(false);
  sent.length = 0;
  expect(await pass.passAnswer(mine, said('可以开'))).toBe(true);
  expect(sent).toEqual([{ bot: 'mine', to: '500', text: '这句还没有发出去。要发给谁？回数字：\n1. 小红\n2. 小明\n都不是就不用理。' }]);
  expect(await pass.passAnswer(mine, said('2'))).toBe(true);
  expect(sent.slice(1).map((x) => `${x.to}:${x.text}`)).toEqual(['81:可以开', '500:已发给小明']);
  expect(await pass.passAnswer(mine, said('1'))).toBe(false);
});

it('问过发给谁又说起别的，后面随口的数字不会把那句发出去', async () => {
  await save('mine', { notifyTo: ME });
  await waits('mine', '81', '小明');
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('试一下价格'))).toBe(true);
  expect(await pass.passAnswer(mine, said('看看菜单'))).toBe(false);
  expect(await pass.passAnswer(mine, said('1'))).toBe(false);
  expect(sent.filter((x) => x.to === '81')).toEqual([]);
});

it('对助手说“回复 王总的邮件”是让它记事，写了冒号的才发给客人', async () => {
  await link();
  await waits('site', 'v3', '访客三');
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('回复 王总的邮件，明天下午五点'), { quiet: true })).toBe(false);
  expect(await pass.passAnswer(mine, said('在的'), { quiet: true })).toBe(false);
  expect(await pass.passAnswer(mine, said('回复：在的'), { quiet: true })).toBe(true);
  expect(sent.at(-1)!.text).toBe('已发给访客三');
});

it('机器人换了主人，就不能再替它回', async () => {
  await link();
  await waits('site', 'v2', '访客二');
  await db.execute("UPDATE bots SET owner_id = 'bob' WHERE id = 'site'");
  sent.length = 0;
  await pass.passAnswer(await bot('mine'), said('回复 在的'));
  expect(sent.map((x) => x.text)).toEqual(['没有发出去：那个机器人已经停了']);
  await db.execute("UPDATE bots SET owner_id = 'alice' WHERE id = 'site'");
});

it('明天休息时，下班留言写明下次是哪天', () => {
  const hours = { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };
  const say = (at: string, days = hours.days) => withDay('09:00 到 18:00 有人在', { ...hours, days }, 'Asia/Shanghai', new Date(at));
  expect(say('2026-12-19T04:00:00Z')).toBe('周一 09:00 到 18:00 有人在'); // 周六中午
  expect(say('2026-12-21T00:00:00Z')).toBe('09:00 到 18:00 有人在'); // 周一 8 点
  expect(say('2026-12-21T12:00:00Z')).toBe('周二 09:00 到 18:00 有人在');
  expect(say('2026-12-21T12:00:00Z', [1])).toBe('周一 09:00 到 18:00 有人在');
  expect(say('2026-12-19T04:00:00Z', [0, 1, 2, 3, 4, 5, 6])).toBe('09:00 到 18:00 有人在');
  expect(withDay('from 09:00 to 18:00', hours, 'UTC', new Date('2026-12-19T04:00:00Z'))).toBe('on Monday from 09:00 to 18:00');
});
