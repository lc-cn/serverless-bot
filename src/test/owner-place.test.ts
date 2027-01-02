import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import type { Message, MessageEvent } from '@/types';
import { withDay } from '@/lib/shared/work-hours';

/** 没设过“有事通知我”时怎么找到主人，主人在聊天软件里怎么直接回客人 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-owner-place-'));
const sent: { bot: string; to: string; text: string }[] = [];
/** 每条消息下面的按钮，和 sent 一一对应 */
let keys: ReplyButton[][] = [];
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
    keys[sent.length - 1] = extrasOf(message as Message).buttons;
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
  keys = [];
  await db.execute('DELETE FROM assistant_people');
  const kv = (await import('@/lib/data-layer')).getKvRedis();
  for (const key of ['told-about', 'last-answered', 'notified', 'to-pass']) await kv.del(`bots:${key}:mine:500`);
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
  expect(sent).toEqual([{ bot: 'mine', to: '500', text: expect.stringMatching(/^来自「site」\n🔔 访客一.*\n能开发票吗\n\n点“回他”再说，或者发“回复：你要说的话”/) }]);
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('回复 可以开'))).toBe(true);
  expect(sent.at(-1)!.text).toBe('已发给访客一。接下来 1 小时他说的话都转给你，机器人先不答。聊完了就点“机器人接着答”。');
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
  expect(sent).toEqual([{ bot: 'mine', to: '500', text: '这句还没有发出去。要发给谁？点数字：\n1. 小红（说：能开发票吗）\n2. 小明（说：能开发票吗）\n都不是就不用理。' }]);
  expect(await pass.passAnswer(mine, said('2'))).toBe(true);
  expect(sent.slice(1).map((x) => `${x.to}:${x.text}`)).toEqual(['81:可以开', '500:已发给小明。接下来 1 小时他说的话都转给你，机器人先不答。聊完了就点“机器人接着答”。']);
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
  expect(sent.at(-1)!.text).toMatch(/^已发给访客三。/);
});

it('没有名字的访客写明是谁；回过以后他接着说的话转过来，还能接着回，发“接着答”机器人马上又答', async () => {
  await link();
  const v = { peerType: 'contact' as const, peerId: 'w62edd9f1' };
  await waits('site', v.peerId, v.peerId);
  expect(sent[0].text).toContain('🔔 访客 · d9f1 ');
  const [mine, site] = [await bot('mine'), await bot('site')];
  expect(await pass.passToOwner(site, v, v.peerId, '在吗')).toBe(false);
  await pass.passAnswer(mine, said('回复：可以开'), { quiet: true });
  sent.length = 0;
  expect(await pass.passToOwner(site, v, v.peerId, '抬头写什么')).toBe(true);
  expect(sent).toEqual([{ bot: 'mine', to: '500', text: '💬 访客 · d9f1：抬头写什么' }]);
  for (const text of ['回复：写公司名', '回复：还有税号']) await pass.passAnswer(mine, said(text), { quiet: true });
  expect(sent.slice(1).map((x) => x.text)).toEqual(['已发给访客 · d9f1', '已发给访客 · d9f1']);
  // 又有别人来，就要问清楚
  await waits('site', 'v9', '访客九');
  await pass.passAnswer(mine, said('回复：好的'), { quiet: true });
  expect(sent.at(-1)!.text).toContain('1. 访客九（说：能开发票吗）\n2. 访客 · d9f1（说：抬头写什么）');
  // “访客”说不清是谁，不发；说全名字才行；引用着说“接着答”是交还那一位，不会发给他；不引用的都交还
  expect(await pass.passAnswer(mine, said('访客'), { quiet: true })).toBe(false);
  await pass.passAnswer(mine, said('回复：好的'), { quiet: true });
  await pass.passAnswer(mine, said('访客九'), { quiet: true });
  expect(sent.at(-1)!.text).toMatch(/^已发给访客九。/);
  const v8 = { peerType: 'contact' as const, peerId: 'v8' };
  await waits('site', 'v8', '访客八');
  const quoting = { ...said('在的'), content: [{ type: 'reply', data: { messageId: String(sent.length) } }, { type: 'text', data: { text: '在的' } }] } as never;
  await pass.passAnswer(mine, quoting, { quiet: true });
  expect(sent.at(-1)!.text).toMatch(/^已发给访客八。/);
  const back = { ...(quoting as object), id: 'back', content: [(quoting as MessageEvent).content[0], { type: 'text', data: { text: '接着答' } }] } as never;
  expect(await pass.passAnswer(mine, back, { quiet: true })).toBe(true);
  expect(sent.at(-1)!.text).toBe('好，访客八再说话由机器人答。');
  expect(await settings.getChatPausedUntil('site', v8)).toBeNull();
  const { getChatStore } = await import('@/lib/persistence');
  expect((await getChatStore().listMessages({ platform: 'web', botId: 'site', peerId: 'v8', peerType: 'contact' })).map((m) => m.text)).toEqual(['在的']);
  expect(await pass.passAnswer(mine, said('接着答'), { quiet: true })).toBe(true);
  expect(sent.at(-1)!.text).toBe('好，访客九再说话由机器人答。\n还由你回的：访客 · d9f1。再发一次“接着答”，就交还下一位。');
  await pass.passAnswer(mine, said('接着答'), { quiet: true });
  expect(sent.at(-1)!.text).toBe('好，访客 · d9f1再说话由机器人答。');
  expect(await settings.getChatPausedUntil('site', v)).toBeNull();
  expect(await pass.passToOwner(site, v, v.peerId, '谢谢')).toBe(false);
  expect(await pass.passAnswer(mine, said('接着答'), { quiet: true })).toBe(false);
});

it('隔了一天再回，先确认是谁；没有人在等时说清楚没发出去', async () => {
  await link();
  const mine = await bot('mine');
  expect(await pass.passAnswer(mine, said('回复：王总的邮件'), { quiet: true })).toBe(false);
  await waits('site', 'v5', '访客五');
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 86_400_000 });
  expect(await pass.passAnswer(mine, said('回复：可以的'), { quiet: true })).toBe(true);
  expect(sent.at(-1)!.text).toBe('这句还没有发出去。要发给访客五（说：能开发票吗），点“发给他”；不是就不用理。');
  await pass.passAnswer(mine, said('1'), { quiet: true });
  expect(sent.at(-1)!.text).toMatch(/^已发给访客五/);
  vi.setSystemTime(Date.now() + 2 * 3_600_000);
  await pass.passAnswer(mine, said('回复：还有一件'), { quiet: true });
  expect(sent.at(-1)!.text).toContain('没有发出去');
  vi.useRealTimers();
});

it('等了三小时、一天的各再说一次，晚上不说；回过的不说', async () => {
  const { remindWaitingIfDue } = await import('@/lib/bots/waiting-reminder');
  const { markWaiting, clearWaiting } = await import('@/lib/chat/waiting');
  const { getChatStore } = await import('@/lib/persistence');
  await link();
  await save('site', { timezone: 'Asia/Shanghai' });
  const noon = Date.parse('2027-03-01T04:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'], now: noon });
  for (const id of ['g1', 'g2']) {
    await getChatStore().appendMessage({ platform: 'web', botId: 'site', peerId: id, peerType: 'contact', message: { id: `m-${id}`, role: 'user', text: `${id} 能开发票吗`, timestamp: noon } as never, cap: 50 });
    await markWaiting('site', { peerType: 'contact', peerId: id }, 'unsure');
  }
  const check = async (hours: number) => {
    sent.length = 0;
    vi.setSystemTime(noon + hours * 3_600_000);
    await remindWaitingIfDue();
    return sent.map((x) => x.text);
  };
  expect(await check(2)).toEqual([]);
  // 没送到的，过十分钟再试
  const { TelegramBot } = await import('@/adapters/telegram/bot');
  vi.mocked(TelegramBot.prototype.sendMessage).mockResolvedValueOnce({ success: false, error: 'HTTP 502' });
  expect(await check(3.2)).toEqual([]);
  const [text, ...more] = await check(3.5);
  expect(more).toEqual([]);
  expect(text).toMatch(/^⏰ 机器人「site」有 2 位客人还在等你回：\n· 访客 · g\d（等了 3 小时）：g\d 能开发票吗\n/);
  await pass.passAnswer(await bot('mine'), said('回复：能开'), { quiet: true });
  expect(sent.at(-1)!.text).toContain('要发给谁');
  expect(await check(4)).toEqual([]);
  await clearWaiting('site', { peerType: 'contact', peerId: 'g1' });
  expect(await check(24.5)).toEqual([expect.stringContaining('有 1 位客人还在等你回')]);
  expect(await check(34)).toEqual([]); // 晚上十点
  expect(await check(50)).toEqual([]);
  vi.useRealTimers();
});

it('资料填到一半没有下文，告诉主人还差什么', async () => {
  const { remindWaitingIfDue } = await import('@/lib/bots/waiting-reminder');
  const { getKvRedis } = await import('@/lib/data-layer');
  await link();
  const now = Date.now() + 20 * 60_000;
  const kv = getKvRedis();
  const item = { key: 'custom', label: '电话', question: '电话多少？' };
  // h2 刚刚又答了一项，h3 已经填完或不填了
  for (const [id, minutes, last] of [['h1', 40, 40], ['h2', 40, 5], ['h3', 40, 40]] as const) {
    await kv.rpush('bots:asking-open', { botId: 'site', peerId: id, at: now - minutes * 60_000 });
    if (id !== 'h3') await kv.set(`bots:asking:chat:site:${id}`, JSON.stringify({ canvasId: 'c', node: 'n', asking: { left: [item], got: [{ key: 'custom', label: '哪天', value: '周六' }], said: '我要订房', misses: 0 }, at: now - last * 60_000 }));
  }
  await remindWaitingIfDue(now);
  expect(sent.map((x) => x.text)).toEqual([expect.stringMatching(/🔔 访客 · h1的资料填到一半，没有下文了\n我要订房\n哪天：周六\n还没填：电话/)]);
  await remindWaitingIfDue(now + 11 * 60_000);
  expect(sent).toHaveLength(1);
});

const labels = () => keys[sent.length - 1].map((b) => b.text);
/** 点第几条消息下面的哪个按钮，默认是最后一条 */
const tap = async (text: string, { at = sent.length, from = '500' } = {}) => {
  const data = keys[at - 1].find((b) => b.text === text)!.data!;
  return pass.passAnswer(await bot('mine'), { ...said('', from), content: [], tapped: data } as never);
};
const toGuest = async (peerId: string) => (await (await import('@/lib/persistence')).getChatStore().listMessages({ platform: 'web', botId: 'site', peerId, peerType: 'contact' })).filter((m) => m.role !== 'user').map((m) => m.text);
const guestSays = async (peerId: string, text: string) => (await import('@/lib/persistence')).getChatStore().appendMessage({ platform: 'web', botId: 'site', peerId, peerType: 'contact', message: { id: `m${++n}`, role: 'user', text, timestamp: Date.now() } as never, cap: 50 });

it('点“回他”，下一句话就发给他；点“机器人接着答”马上交还。别人点没有用', async () => {
  await link();
  const k1 = { peerType: 'contact' as const, peerId: 'k1' };
  await waits('site', 'k1', '阿一');
  // 机器人没有为他停着，就没有“接着答”
  expect(labels()).toEqual(['回他', '不用回了']);
  expect(Buffer.byteLength(keys[0][1].data!)).toBeLessThanOrEqual(59);
  await tap('回他', { at: 1, from: '501' });
  expect(sent.at(-1)).toMatchObject({ to: '501', text: '这个按钮过期了，请到网页的“会话”里处理。' });
  await tap('回他', { at: 1 });
  expect(sent.at(-1)!.text).toBe('请说，你的下一句话会发给阿一。10 分钟内有效。');
  const mine = await bot('mine');
  // 客人要的是数字，也照样发
  expect(await pass.passAnswer(mine, said('2'), { quiet: true })).toBe(true);
  expect(await toGuest('k1')).toEqual(['2']);
  expect(labels()).toEqual(['再说一句', '机器人接着答']);
  // 只管一句
  expect(await pass.passAnswer(mine, said('提醒我买菜'), { quiet: true })).toBe(false);
  await tap('再说一句');
  await tap('取消');
  expect(await pass.passAnswer(mine, said('提醒我买菜'), { quiet: true })).toBe(false);
  expect(await toGuest('k1')).toEqual(['2']);
  await pass.passToOwner(await bot('site'), k1, '阿一', '好的');
  expect(labels()).toEqual(['回他', '机器人接着答', '不用回了']);
  await tap('机器人接着答');
  expect(sent.at(-1)!.text).toBe('好，阿一再说话由机器人答。');
  expect(await settings.getChatPausedUntil('site', k1)).toBeNull();
});

it('等他说的时候又来了别人，先问清楚；以前问的按钮不能把后来的话发错人', async () => {
  await link();
  const mine = await bot('mine');
  await waits('site', 'k2', '阿二');
  await tap('回他');
  await new Promise((r) => setTimeout(r, 5));
  await waits('site', 'k3', '阿三');
  await pass.passAnswer(mine, said('可以的'), { quiet: true });
  expect(sent.at(-1)!.text).toContain('要发给谁？点数字：\n1. 阿二（说：能开发票吗）\n2. 阿三');
  const first = sent.length;
  await pass.passAnswer(mine, said('回复：明天送到'), { quiet: true });
  await tap('1', { at: first });
  expect(sent.at(-1)!.text).toBe('这个按钮用过或者过期了，这次没有再发。');
  expect([...(await toGuest('k2')), ...(await toGuest('k3'))]).toEqual([]);
  // 收不到点击的平台会把按钮上的字发回来
  await pass.passAnswer(mine, said('回他'), { quiet: true });
  expect(sent.at(-1)!.text).toMatch(/^“回他”是说哪位？\n1\. 阿三/);
  await tap('2');
  await pass.passAnswer(mine, said('可以的'), { quiet: true });
  expect(await toGuest('k2')).toEqual(['可以的']);
});

it('点了“回他”又去做别的、说了“不用回了”，后面的话都不会发给客人', async () => {
  await link();
  const mine = await bot('mine');
  await waits('site', 'n1', '小乙');
  await tap('回他');
  const quoting = { ...said('推迟一小时'), content: [{ type: 'reply', data: { messageId: '9999' } }, { type: 'text', data: { text: '推迟一小时' } }] } as never;
  expect(await pass.passAnswer(mine, quoting, { quiet: true })).toBe(false);
  expect(await pass.passAnswer(mine, said('提醒我买花'), { quiet: true })).toBe(false);
  await tap('回他', { at: 1 });
  expect(await pass.passAnswer(mine, { ...said(''), content: [], tapped: 'todo:done' } as never, { quiet: true })).toBe(false);
  expect(await pass.passAnswer(mine, said('提醒我买花'), { quiet: true })).toBe(false);
  await waits('site', 'n1', '小乙');
  await pass.passAnswer(mine, said('周六可以'));
  expect(sent.at(-1)!.text).toContain('这句还没有发出去');
  await pass.passAnswer(mine, said('不用回了'));
  expect(await pass.passAnswer(mine, said('1'))).toBe(false);
  expect(await toGuest('n1')).toEqual([]);
  // 点前一个“取消”，或者引用别人的提醒，也不再等着
  await tap('回他', { at: 1 });
  const first = sent.length;
  await tap('回他', { at: 1 });
  await tap('取消', { at: first });
  expect(await pass.passAnswer(mine, said('提醒我买花'), { quiet: true })).toBe(false);
  await waits('site', 'n9', '小壬');
  const other = String(sent.length);
  await tap('回他', { at: 1 });
  await pass.passAnswer(mine, { ...said('不用回了'), content: [{ type: 'reply', data: { messageId: other } }, { type: 'text', data: { text: '不用回了' } }] } as never, { quiet: true });
  expect(await pass.passAnswer(mine, said('提醒我买花'), { quiet: true })).toBe(false);
  expect(await toGuest('n1')).toEqual([]);
  // 同时来两句，只发一句
  await waits('site', 'n8', '小戊');
  await tap('回他');
  const both = await Promise.all([pass.passAnswer(mine, said('可以'), { quiet: true }), pass.passAnswer(mine, said('查下库存'), { quiet: true })]);
  expect(both.filter(Boolean)).toHaveLength(1);
  expect(await toGuest('n8')).toHaveLength(1);
  await tap('回他', { at: 1 });
  await tap('取消');
  // 开头的字不能少
  await tap('回他', { at: 1 });
  await pass.passAnswer(mine, said('Reply to the email'));
  expect(await toGuest('n1')).toEqual(['Reply to the email']);
});

it('说“机器人接着答”时还有别人也停着，先问是哪位', async () => {
  await link();
  const mine = await bot('mine');
  await waits('site', 'n2', '小丁');
  await pass.passAnswer(mine, said('回复：在的'), { quiet: true });
  await settings.pauseChat('site', { peerType: 'contact', peerId: 'n3' }, Date.now() + 3_600_000);
  await waits('site', 'n3', '小丙');
  await pass.passAnswer(mine, said('机器人接着答'), { quiet: true });
  expect(sent.at(-1)!.text).toMatch(/^“机器人接着答”是说哪位？\n1\. 小丙.*\n2\. 小丁/);
  await tap('1');
  expect(sent.at(-1)!.text).toMatch(/^好，小丙再说话由机器人答/);
  expect(await settings.getChatPausedUntil('site', { peerType: 'contact', peerId: 'n2' })).not.toBeNull();
});

it('提醒发出以前他又说的那句，主人没看到，点“不用回了”时先给他看', async () => {
  await link();
  await guestSays('n4', '能开发票吗');
  await new Promise((r) => setTimeout(r, 5));
  await guestSays('n4', '能开');
  await new Promise((r) => setTimeout(r, 5));
  await waits('site', 'n4', '小辛');
  await tap('不用回了');
  expect(sent.at(-1)!.text).toContain('小辛后来又说了：能开\n');
  await tap('不用回了');
  expect(sent.at(-1)!.text).toMatch(/^好，小辛不用回了/);
});

it('点“不用回了”就不再算在等；他后来又说了话的，先给主人看', async () => {
  const { markWaiting, getWaiting } = await import('@/lib/chat/waiting');
  await link();
  const k4 = { peerType: 'contact' as const, peerId: 'k4' };
  await markWaiting('site', k4, 'human');
  await settings.pauseChat('site', k4, Date.now() + 3_600_000);
  await waits('site', 'k4', '阿四');
  await new Promise((r) => setTimeout(r, 5));
  await guestSays('k4', '要改成周六');
  await tap('不用回了');
  expect(sent.at(-1)!.text).toContain('阿四后来又说了：要改成周六\n还在等你回。');
  expect(await getWaiting('site', k4)).not.toBeNull();
  // 没有按钮、只能说这几个字时，第二次也要能成
  await pass.passAnswer(await bot('mine'), said('不用回了'), { quiet: true });
  expect(sent.at(-1)!.text).toBe('好，阿四不用回了。他再说话由机器人答。');
  expect(labels()).toEqual(['回他']);
  expect(await getWaiting('site', k4)).toBeNull();
  expect(await settings.getChatPausedUntil('site', k4)).toBeNull();
  // 有人在网页上接手着的，不替他交还
  await settings.pauseChat('site', k4, settings.PAUSE_FOREVER);
  await waits('site', 'k4', '阿四');
  expect(labels()).toEqual(['回他', '不用回了']);
  await tap('不用回了', { at: sent.length });
  expect(await settings.getChatPausedUntil('site', k4)).toBe(settings.PAUSE_FOREVER);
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
