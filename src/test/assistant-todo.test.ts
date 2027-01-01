import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '@/lib/assistant/people';
import type { LlmChatResult } from '@/llm/types';
import type { BotConfig, MessageEvent } from '@/types';
import { nextOf, startOf, type Repeating } from '@/lib/assistant/todo/repeat';
import { sayTime } from '@/lib/assistant/todo/time';
import { zonedTime } from '@/lib/shared/schedule-time';

/** 提醒：一句话设好，到点叫，没理会再叫一次 */

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-todo-'));
const ai = vi.hoisted(() => ({ on: true, asked: [] as { tools?: { function: { name: string } }[] }[], answers: [] as Partial<LlmChatResult>[] }));
// 这里测没有“转通知”接手时的那条路；转通知自己在 assistant-notes.test.ts 里测
vi.mock('@/lib/assistant/notes/config', () => ({ NOTICE_READY: false }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: ['bots:read', 'bots:update'] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/customers/assistant', async (original) => ({
  ...(await original<typeof import('@/lib/customers/assistant')>()),
  findBrain: async () => (ai.on ? { modelRef: 'm', prompt: '' } : null),
  chatAs: async (_bot: unknown, _ref: string, request: (typeof ai.asked)[number]) => {
    ai.asked.push(JSON.parse(JSON.stringify(request)));
    return { content: '', ...(ai.answers.shift() ?? { content: 'AI 来答' }) };
  },
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ZONE = 'Asia/Shanghai';
/** 北京时间 */
const bj = (text: string) => Date.parse(`${text.replace(' ', 'T')}:00+08:00`);
/** 周一上午十点 */
const TEN = bj('2027-01-04 10:00');

type Button = { text: string; data: string };
let replies: { text: string; buttons: Button[] }[] = [];
let calls: { text: string; buttons: Button[] }[] = [];
let person: Person;
let db: typeof import('@/lib/data-layer').db;
let items: typeof import('@/lib/assistant/items');
let people: typeof import('@/lib/assistant/people');
let due: typeof import('@/lib/assistant/due');
let deliver: typeof import('@/lib/notices/deliver').deliverOutgoing;
let handle: typeof import('@/lib/assistant/handle').handleMine;
let settings: typeof import('@/lib/bots/bot-settings');
let itemRoute: typeof import('@/app/api/bots/[bot_id]/assistant/items/[id]/route');
let listRoute: typeof import('@/app/api/bots/[bot_id]/assistant/items/route');
let home: typeof import('@/app/api/bots/[bot_id]/assistant/route');

const config = { id: 'tg', platform: 'telegram', name: '小助手', enabled: true, ownerId: 'alice', config: { accessToken: '9:t', secret: 's' }, createdAt: 1, updatedAt: 1 } as BotConfig;
const bot = {
  id: 'tg', platform: 'telegram', name: '小助手', startTyping: () => () => undefined,
  reply: async (_e: unknown, m: { type: string; data: { text?: string; buttons?: Button[] } }[]) => {
    replies.push({ text: m.find((s) => s.type === 'text')!.data.text!, buttons: m.find((s) => s.type === 'buttons')?.data.buttons ?? [] });
    return { success: true };
  },
} as never;
let n = 0;
const send = async (extra: Partial<MessageEvent>) => {
  const event = { id: `e${++n}`, type: 'message', subType: 'private', platform: 'telegram', botId: 'tg', timestamp: Date.now(), sender: { userId: '7' }, content: [], rawContent: '', ...extra } as MessageEvent;
  person = (await people.getPerson(person.id))!;
  await handle(bot, { who: 'person', person, settings: await settings.getBotSettings('tg'), event });
  // 同一毫秒里说的话分不出先后
  vi.setSystemTime(Date.now() + 1);
  return replies.at(-1)!;
};
const say = (text: string) => send({ content: [{ type: 'text', data: { text } }], rawContent: text });
const quote = (text: string, said: string) => send({ content: [{ type: 'reply', data: { messageId: 'q', text: said } }, { type: 'text', data: { text } }], rawContent: text, raw: { reply_to_message: { from: { id: 9 } } } } as never);
const tap = (button: Button) => send({ tapped: button.data });
const at = (time: number) => vi.setSystemTime(time);
const minute = async (time: number) => {
  at(time);
  calls = [];
  await due.queueDueItems(time);
  await deliver();
  return calls;
};
/** 从 from 起一分钟一分钟过，记下每次叫的时间 */
const pass = async (from: number, to: number, step = 30 * MINUTE) => {
  const all: string[] = [];
  for (let t = from; t <= to; t += step) for (const c of await minute(t)) all.push(`${new Date(t + 8 * HOUR).toISOString().slice(5, 16).replace('T', ' ')} ${c.text}`);
  return all;
};
const todos = () => items.listItems(person.id, 'todo');
const one = async () => (await todos())[0];
const call = (name: string, args: object): Partial<LlmChatResult> => ({ toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] }) as never;
const routeOf = (id: string) => ({ params: Promise.resolve({ bot_id: 'tg', id }) });
const req = (method: string, body?: object) => new NextRequest('http://t/api', { method, ...(body ? { body: JSON.stringify(body) } : {}) });

beforeAll(async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '');
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  for (const m of ['log', 'info', 'debug', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: TEN });
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('alice', 'a@test.local', 'a', 1, '2026-01-01', '2026-01-01')");
  await import('@/adapters');
  settings = await import('@/lib/bots/bot-settings');
  items = await import('@/lib/assistant/items');
  people = await import('@/lib/assistant/people');
  due = await import('@/lib/assistant/due');
  deliver = (await import('@/lib/notices/deliver')).deliverOutgoing;
  handle = (await import('@/lib/assistant/handle')).handleMine;
  itemRoute = await import('@/app/api/bots/[bot_id]/assistant/items/[id]/route');
  listRoute = await import('@/app/api/bots/[bot_id]/assistant/items/route');
  home = await import('@/app/api/bots/[bot_id]/assistant/route');
  await (await import('@/lib/persistence/data')).saveBot(config);
  await settings.saveBotSettings('tg', { ...settings.DEFAULT_BOT_SETTINGS, uses: ['self'] });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    if (url.endsWith('/sendMessage')) calls.push({ text: body.text, buttons: (body.reply_markup?.inline_keyboard?.flat() ?? []).map((b: { text: string; callback_data: string }) => ({ text: b.text, data: b.callback_data.replace(/^#tap:/, '') })) });
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
});
beforeEach(async () => {
  at(TEN);
  ai.on = true;
  ai.asked = [];
  ai.answers = [];
  replies = [];
  (globalThis as { __noticePace?: Map<string, unknown> }).__noticePace?.clear();
  for (const table of ['outgoing_targets', 'outgoing', 'assistant_asks', 'assistant_turns', 'assistant_items', 'assistant_people']) await db.execute(`DELETE FROM ${table}`);
  ({ person } = await people.connectPerson(config, 'alice', { peerId: '7', name: '我', timezone: ZONE }));
  await people.agree(person.id);
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('一句话设好，不经过 AI', () => {
  // 现在是 2027-01-04 周一 10:00
  it.each([
    ['明天下午三点提醒我给妈妈打电话', '01-05 15:00', '给妈妈打电话'],
    ['提醒我明天下午3点给妈妈打电话', '01-05 15:00', '给妈妈打电话'],
    ['明天下午三点开会提醒我', '01-05 15:00', '开会'],
    ['帮我明天15:30提醒一下我去接孩子。', '01-05 15:30', '去接孩子'],
    ['明天15:30提醒我去接孩子。', '01-05 15:30', '去接孩子'],
    ['半小时后提醒我关火', '01-04 10:30', '关火'],
    ['过20分钟叫我', '01-04 10:20', '时间到了'],
    ['一个半小时后叫我', '01-04 11:30', '时间到了'],
    ['两小时后提醒我收衣服', '01-04 12:00', '收衣服'],
    ['3天后提醒我还书', '01-07 09:00', '还书'],
    ['明早七点半叫我起床', '01-05 07:30', '起床'],
    ['今晚八点提醒我倒垃圾', '01-04 20:00', '倒垃圾'],
    ['今晚十二点提醒我抢票', '01-05 00:00', '抢票'],
    ['三点提醒我吃药', '01-04 15:00', '吃药'],
    ['九点提醒我吃药', '01-04 21:00', '吃药'],
    ['下午三点二十提醒我开会', '01-04 15:20', '开会'],
    ['下午三点一起吃饭提醒我', '01-04 15:00', '一起吃饭'],
    ['周五早上9点提醒我交报告', '01-08 09:00', '交报告'],
    ['下周一上午十点提醒我交报告', '01-11 10:00', '交报告'],
    ['周日晚上8点提醒我交作业', '01-10 20:00', '交作业'],
    ['1月20号提醒我续费', '01-20 09:00', '续费'],
    ['20号下午两点提醒我续费', '01-20 14:00', '续费'],
    ['2号提醒我交房租', '02-02 09:00', '交房租'],
    ['后天提醒我还书', '01-06 09:00', '还书'],
    ['明天中午提醒我订餐', '01-05 12:00', '订餐'],
    ['明天上午８：３０提醒我打针', '01-05 08:30', '打针'],
    ['1 分钟后提醒我喝水', '01-04 10:01', '喝水'],
    ['remind me to drink water in 1 minute', '01-04 10:01', 'drink water'],
    ['remind me to call Mom at 3 pm tomorrow', '01-05 15:00', 'call Mom'],
    ['帮我设个闹钟明天早上六点', '01-05 06:00', '时间到了'],
    ['明早七点的闹钟', '01-05 07:00', '时间到了'],
    ['别忘了提醒我明天下午3点去面试，谢谢', '01-05 15:00', '去面试'],
    ['提醒：明天下午3点面试', '01-05 15:00', '面试'],
    ['十分钟叫我', '01-04 10:10', '时间到了'],
    ['一周后提醒我复查', '01-11 09:00', '复查'],
    ['一个月后提醒我复查', '02-04 09:00', '复查'],
    ['下个月5号提醒我交房租', '02-05 09:00', '交房租'],
    ['月底提醒我对账', '01-31 09:00', '对账'],
    ['下午8点提醒我关店', '01-04 20:00', '关店'],
    ['六点叫我起床', '01-05 06:00', '起床'],
    ['明天十一点提醒我睡觉', '01-05 23:00', '睡觉'],
    ['明天下午三点提醒我开会可以吗', '01-05 15:00', '开会'],
    ['上午十一点提醒我休息一下', '01-04 11:00', '休息一下'],
    ['定个明天早上六点的闹钟', '01-05 06:00', '时间到了'],
    ['明天下午三点提醒我还花呗', '01-05 15:00', '还花呗'],
    ['明天下午三点提醒我说谢谢', '01-05 15:00', '说谢谢'],
    ['明天下午三点提醒我去酒吧', '01-05 15:00', '去酒吧'],
    ['remind me to call mom tomorrow at 3pm', '01-05 15:00', 'call mom'],
    ['Remind me in 20 minutes to check the oven', '01-04 10:20', 'check the oven'],
    ['tomorrow at 15:00 remind me to call mom', '01-05 15:00', 'call mom'],
  ])('%s', async (text, when, what) => {
    await say(text);
    const item = await one();
    expect([ai.asked.length, item?.text, item && new Date(item.remindAt! + 8 * HOUR).toISOString().slice(5, 16).replace('T', ' ')]).toEqual([0, what, when]);
    expect(item.occurrenceAt).toBe(item.remindAt);
    expect(replies.at(-1)!.text).toContain(what);
  });

  it.each([
    ['每月10号还信用卡', '每月10号早上9:00', '01-10 09:00'],
    ['每天早上8点提醒我吃药', '每天早上8:00', '01-05 08:00'],
    ['每周一三五晚上七点提醒我健身', '每周一、三、五晚上7:00', '01-04 19:00'],
    ['每个工作日下午六点提醒我打卡', '每个工作日晚上6:00', '01-04 18:00'],
    ['每两周的周三下午两点提醒我开会', '每两周的周三下午2:00', '01-06 14:00'],
    ['每月最后一天提醒我对账', '每月最后一天早上9:00', '01-31 09:00'],
    ['每年3月5日提醒我订蛋糕', '每年3月5日早上9:00', '03-05 09:00'],
    ['周一到周五早上七点叫我起床', '每个工作日早上7:00', '01-05 07:00'],
    ['每月底提醒我对账', '每月最后一天早上9:00', '01-31 09:00'],
    ['每晚十点提醒我吃药', '每天晚上10:00', '01-04 22:00'],
    ['每天十一点提醒我睡觉', '每天晚上11:00', '01-04 23:00'],
    ['pay the credit card on the 10th of every month', 'Every month on day 10', '01-10 09:00'],
    ['every weekday at 9am remind me to check in', 'Every weekday at 9:00 AM', '01-05 09:00'],
  ])('%s', async (text, rule, first) => {
    const { text: said } = await say(text);
    const item = await one();
    expect(ai.asked).toEqual([]);
    expect(said).toContain(rule);
    expect(new Date(item.remindAt! + 8 * HOUR).toISOString().slice(5, 16).replace('T', ' ')).toBe(first);
    expect(item.nextAt).toBeGreaterThan(item.remindAt!);
  });

  it.each([
    '明天下午三点提醒我开会，提前十分钟再叫一次', '明天提醒我妈吃药', '每两周的周三开会，到六月底为止', '每天8点开门吗', '明天下午三点开会', '提醒我下班以前交周报',
    '每隔两天提醒我浇花', '明天三点半或者四点提醒我', '我明天下午三点叫我妈来', '如果下雨明天提醒我带伞', '好的', '今天好累', '上午九点你没提醒我', '上午不提醒我', '每天开会真烦', '每天早上八点上课好困', '每天几点睡合适', '每天喝多少水', '上周五下午三点提醒我交报告', '每晚都睡不好', '每早六点就醒了', '每天都很累', '每周五都开会', '提醒我明天晚饭后吃药', '提醒我明天早起', '订明天下午三点的机票', '每天这个时候提醒我吃药', '提醒我下午五点前交表', '提醒我周五前交报告', '提醒我明天三点左右出门', '每天提醒我三次喝水', '每天早上八点提醒我吃药吃一周', '每周三次健身', '每天早上和晚上吃药', '明早八点别叫我', '明天早点起床', '叫我小王就行', '明天提醒我女朋友吃药', "don't remind me to call mom tomorrow", 'is the shop open every day', '明天要开会吗', '把提醒都说一遍给我听',
    '明天下午3点提醒我还有后天也提醒', '今晚一点提醒我睡觉', '早一点提醒我', '提醒我下周末去爬山', '25点提醒我', '2月30号提醒我交钱',
  ])('拿不准的交给 AI：%s', async (text) => {
    await say(text);
    expect(await todos()).toEqual([]);
    expect(replies.at(-1)!.text).toBe('AI 来答');
  });

  it('分不清上午下午、没说时间、已经过了：出按钮问，或者直接回一句时间', async () => {
    const asked = await say('明天三点提醒我开会');
    expect(asked.buttons.map((b) => b.text)).toEqual(['凌晨3:00', '下午3:00']);
    expect(await todos()).toEqual([]);
    expect((await say('下午')).text).toContain('明天（1月5日 周二）下午3:00');
    // 按钮已经不能再点，也不会再设一条
    expect((await tap(asked.buttons[0])).text).toContain('过期');
    await say('下午四点');
    expect(await todos()).toHaveLength(1);

    const { buttons, text } = await say('提醒我买牛奶');
    expect(text).toContain('什么时候');
    expect(buttons.map((b) => b.text)).toEqual(['上午11:00', '晚上8:00', '明早9:00']);
    await tap(buttons[1]);
    expect((await todos())[0]).toMatchObject({ text: '买牛奶', remindAt: bj('2027-01-04 20:00') });
    await say('提醒我寄快递');
    await say('明天下午五点');
    expect((await todos()).map((x) => x.text)).toEqual(['买牛奶', '开会', '寄快递']);
    expect((await say('今天早上八点提醒我开会')).text).toContain('已经过了');
    expect((await say('今天提醒我交电费')).buttons.map((b) => b.text)).toEqual(['上午11:00', '晚上8:00']);
  });

  it('半夜说的“明天”先问是哪天；没说几点的写明替他定的', async () => {
    at(bj('2027-01-05 00:30'));
    const { buttons } = await say('明天早上八点叫我');
    expect(buttons.map((b) => b.text)).toEqual(['今天早上8:00', '明天早上8:00']);
    expect((await say('后天下午三点提醒我开会')).buttons).toHaveLength(2);
    at(TEN);
    expect((await say('后天提醒我还书')).text).toContain('没说几点，先按早上9:00');
  });
});

const clockOf = (time: number | null) => time && new Date(time + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');

describe('试用的人碰到的说法', () => {
  beforeEach(() => void (ai.on = false));

  // 现在是 2027-01-04 周一 10:00
  it.each([
    ['提醒我给安娜发邮件，下周一早上十点', '2027-01-11 10:00', '给安娜发邮件'],
    ['提醒我开会明天下午三点', '2027-01-05 15:00', '开会'],
    ['每天背单词 晚上十点叫我', '2027-01-04 22:00', '背单词'],
    ['后天一早叫我取快递', '2027-01-06 08:00', '取快递'],
    ['每年1月20号妈妈生日', '2027-01-20 09:00', '妈妈生日'],
    ['七点叫醒我', '2027-01-05 07:00', '起床'],
    ['remind me to email Anna next Monday at 10am', '2027-01-11 10:00', 'email Anna'],
    ['remind me to pay rent on Jan 8 at 9am', '2027-01-08 09:00', 'pay rent'],
    ['remind me to email Anna on January 20', '2027-01-20 09:00', 'email Anna'],
    ['remind me to join standup every weekday at 9:45', '2027-01-05 09:45', 'join standup'],
    ['remind me to sleep at midnight', '2027-01-05 00:00', 'sleep'],
    ['remind me to take out trash every other Wednesday at 7pm', '2027-01-06 19:00', 'take out trash'],
    ['remind me to pay rent on the last day of every month at 9 am', '2027-01-31 09:00', 'pay rent'],
    ['remind me tomorrow to call mom at 3pm', '2027-01-05 15:00', 'call mom'],
    ['remind me to send the weekly report tomorrow at 3pm', '2027-01-05 15:00', 'send the weekly report'],
    ['wake me up at 7', '2027-01-05 07:00', 'Wake up'],
    ['remind me to call mom tommorow at 3pm', '2027-01-05 15:00', 'call mom'],
    ['remind me to pay rent Fri at 5pm', '2027-01-08 17:00', 'pay rent'],
    ['set an alarm for 6am', '2027-01-05 06:00', 'Time is up'],
    ['wake me up at seven thirty', '2027-01-05 07:30', 'Wake up'],
    ['remind me to read for 30 minutes at 9pm', '2027-01-04 21:00', 'read for 30 minutes'],
    ['remind me to work on the second chapter at 6pm', '2027-01-04 18:00', 'work on the second chapter'],
    ['提醒我签到，每天早上八点', '2027-01-05 08:00', '签到'],
    ['remind me to go to bed at 11', '2027-01-04 23:00', 'go to bed'],
    ['remind me to go to the gym at 7 in the morning', '2027-01-05 07:00', 'go to the gym'],
    ['set an alarm for 6 tomorrow morning', '2027-01-05 06:00', 'Time is up'],
    ['remind me to take the second pill at 8pm', '2027-01-04 20:00', 'take the second pill'],
    ['remind me to do yoga on March 3 2028 at 9am', '2028-03-03 09:00', 'do yoga'],
    ['2028年3月3日提醒我换护照', '2028-03-03 09:00', '换护照'],
  ])('直接设好：%s', async (text, when, what) => {
    await say(text);
    expect((await todos()).map((x) => [x.text, clockOf(x.remindAt)])).toEqual([[what, when]]);
  });

  it.each([
    ['下周四晚上7点开家长会', ['到点叫我', '不用'], '2027-01-14 19:00'],
    ['今晚12点前交报告', ['今天上午11:00', '今天晚上8:00', '今天晚上11:00', '不用'], '2027-01-04 11:00'],
    ['一天三次提醒我吃药', ['就这样', '不用'], '2027-01-04 12:00'],
    ['remind me to email Anna next Friday', ['Fri, Jan 8 9:00 AM', 'Fri, Jan 15 9:00 AM'], '2027-01-08 09:00'],
    ['remind me to email Anna by 5pm', ['today at 11:00 AM', 'today at 4:00 PM', 'No'], '2027-01-04 11:00'],
    ['remind me to buy milk', ['11:00 AM', '8:00 PM', 'Tomorrow 9:00 AM'], '2027-01-04 11:00'],
  ])('先问一句：%s', async (text, choices, first) => {
    const { buttons } = await say(text);
    expect(buttons.map((b) => b.text)).toEqual(choices);
    expect(await todos()).toEqual([]);
    await tap(buttons[0]);
    expect(clockOf((await one()).remindAt)).toBe(first);
  });

  it.each([
    "remind me to call mom on Mother's Day at 9am", 'remind me to call mom Christmas morning at 9am', 'remind me to call mom end of March at 9am', 'remind me to call mom on wensday at 5pm', 'remind me to call mom on Black Friday at 9am', 'set an alarm for 7 and 8', 'wake me up at ten to seven tomorrow', 'remind me at 10 to 7 to leave', 'remind me to leave at five twenty tomorrow', "remind me to call mom on New Year's at 9am",
    'remind me to lift weights Mon-Fri at 7am', 'remind me to call mom sat 3pm', 'remind me to call mom at half past 5 tomorrow', 'remind me to call mom on April 31 at 9am', 'remind me to call mom on March third at 9am', 'remind me to call mom in a few days at 9am', 'remind me to call mom on Christmas at 9am', 'remind me to read every day at 9am for two weeks', 'remind me to take pills starting tomorrow at 9am', 'remind me that the meeting is at 3pm', '提醒我看书看到晚上十点', '提醒我告诉小王会议是下午三点',
    'remind me to read on 1/8', 'remind me to book flights for May 5', 'remind me to call Anna the week after next at 9am', 'remind me to call mom tomorrow at 3pm and then email Bob', 'remind me to drink water every hour', 'remind me to run on the 3rd Friday at 9am',
    '提醒我订周五', '每隔两天提醒我浇花', '提醒我下班以前交周报', '每周五前交周报',
  ])('认不全就不设，说清怎么说：%s', async (text) => {
    const { text: said } = await say(text);
    expect(await todos()).toEqual([]);
    expect(said).toMatch(/没有设|直接说想几点|nothing was set/);
  });

  it.each(['每天加班到十点', 'Traffic is terrible every morning', 'closed on Mondays', 'tell me the weather tomorrow', '明天天气真好', '今天去公园玩了', '没有了', 'hello', 'I like Fridays', 'see you tomorrow'])('闲聊不问：%s', async (text) => {
    expect((await say(text)).text).toMatch(/没看懂|did not understand/);
  });

  it('有 AI 时，拿不准的还是交给 AI', async () => {
    ai.on = true;
    expect((await say('下周四晚上7点开家长会')).text).toBe('AI 来答');
  });

  it.each([
    ['算了不要了', null], ['取消接娃的提醒', null], ['不对 改成周一早上7点半', '2027-01-11 07:30'], ['提前十分钟叫我', '2027-01-05 14:50'],
  ])('刚设好就说：%s', async (text, when) => {
    await say('明天下午三点提醒我接娃');
    await say(text);
    expect((await todos()).map((x) => clockOf(x.remindAt))).toEqual(when ? [when] : []);
  });

  it.each([
    ['change it to 2pm', '2027-01-05 14:00'], ['no, 4pm', '2027-01-05 16:00'], ['move it to friday', '2027-01-08 15:00'], ['change call mom to 2pm', '2027-01-05 14:00'], ['10 minutes earlier', '2027-01-05 14:50'], ['cancel it', null], ['delete call mom', null],
  ])('英文刚设好就说：%s', async (text, when) => {
    await say('remind me to call mom tomorrow at 3pm');
    await say(text);
    expect((await todos()).map((x) => clockOf(x.remindAt))).toEqual(when ? [when] : []);
  });

  it('刚设的重复，提前是以后都提前；全部停掉要先问', async () => {
    await say('每天下午三点提醒我开会');
    expect((await say('提前十分钟叫我')).text).toContain('每天下午2:50');
    await say('明天下午三点提醒我接娃');
    const { buttons } = await say('停掉所有提醒');
    expect(await todos()).toHaveLength(2);
    expect((await tap(buttons[0])).text).toBe('2 件提醒都删掉了。');
    expect(await todos()).toEqual([]);
  });

  it.each(['cancel gym', 'gym is done', 'change gym to 5pm', 'cancel the rent', 'is go buy milk done', "go buy milk isn't done", 'he is done'])('英文按整个词找，找不到就不动：%s', async (text) => {
    await say('remind me to go buy milk tomorrow at 3pm');
    await say(text);
    expect((await todos()).map((x) => clockOf(x.remindAt))).toEqual(['2027-01-05 15:00']);
  });

  it('说了 am、pm 的不再猜早晚', async () => {
    at(bj('2027-01-04 14:00'));
    await say('remind me to call mom at 10am');
    expect(clockOf((await one()).remindAt)).toBe('2027-01-05 10:00');
    await say('change it to 8pm');
    await say('change it to 11am');
    expect(clockOf((await one()).remindAt)).toBe('2027-01-05 11:00');
  });

  it('中文里夹的英文词也找得到；只对上一个词、还没叫过的先问', async () => {
    await say('明天下午三点提醒我开zoom会');
    expect((await say('取消zoom')).text).toBe('删掉了：开zoom会');
    await say('remind me to buy milk tomorrow at 3pm');
    expect((await say('the milk is finished')).buttons.map((b) => b.text)).toEqual(['Yes, done', 'Not yet']);
    expect(await todos()).toHaveLength(1);
  });

  it('叫过以后改到别的日子，还是原来的几点', async () => {
    await say('上午十一点提醒我吃药');
    await minute(bj('2027-01-04 11:00'));
    expect((await say('改到明天')).text).toContain('上午11:00');
  });

  it('对不上全部的先问；不是在说做完的不理', async () => {
    await say('上午十一点提醒我给妈妈打电话');
    await minute(bj('2027-01-04 11:00'));
    await say('妈妈打电话了');
    expect(await todos()).toHaveLength(1);
    const { buttons } = await say('打完电话了');
    expect(await todos()).toHaveLength(1);
    await tap(buttons[0]);
    expect(await todos()).toEqual([]);
  });

  it('叫了“去进货”，说“进完货了”就是做完了；没做的不算', async () => {
    await say('中午十二点提醒我去进货');
    await minute(bj('2027-01-04 12:00'));
    await say('还没进完货');
    expect(await todos()).toHaveLength(1);
    expect((await say('进完货了')).text).toBe('好，做完了：去进货');
  });

  it('同名的写上时间，回按钮上的字也认得出是哪件', async () => {
    await say('早上十点半提醒我喂药');
    await say('中午十二点提醒我喂药');
    expect((await say('取消喂药')).buttons.map((b) => b.text)).toEqual(['喂药 上午10:30', '喂药 中午12:00']);
    await minute(bj('2027-01-04 10:30'));
    await minute(bj('2027-01-04 12:00'));
    await say('✓ 喂药 上午10:30');
    expect((await todos()).map((x) => clockOf(x.occurrenceAt))).toEqual(['2027-01-04 12:00']);
  });

  it('叫过没做的一律说原定时间；自己说的晚点叫另外写', async () => {
    await say('每天早上七点半提醒我吃药');
    await minute(bj('2027-01-05 07:30'));
    expect((await say('我有什么提醒')).text).toContain('吃药：原定今天（1月5日 周二）早上7:30（每天早上7:30，下次 1月6日 周三）');
    const read = async () => (await (await listRoute.GET(req('GET'), routeOf('') as never)).json()).items[0];
    expect(await read()).toMatchObject({ nextAt: bj('2027-01-06 07:30'), again: null });
    await say('晚一小时');
    expect((await say('我有什么提醒')).text).toContain('8:30 再叫');
    expect((await read()).again).toBeGreaterThan(bj('2027-01-05 08:29'));
  });

  it('积了很多没做的，也看得到接下来的', async () => {
    for (let i = 0; i < 12; i++) await items.addItem(person.id, `late${i}`, { kind: 'todo', text: `旧事${i}`, occurrenceAt: TEN - (i + 1) * HOUR, remindAt: null });
    await say('明天下午三点提醒我接娃');
    const { text } = await say('我有什么提醒');
    expect(text).toContain('接娃');
    expect(text).toContain('还有 3 件更早的');
  });

  it('补叫时，按时叫过的写在“再叫你一次”下面', async () => {
    await say('十点半提醒我喂猫');
    await say('十一点半提醒我开会');
    await minute(bj('2027-01-04 10:30'));
    const [{ text }] = await minute(bj('2027-01-04 12:30'));
    expect(text).toMatch(/没能准时叫你：\n· 开会（晚了1小时）\n再叫你一次：\n· 喂猫$/);
  });
});

describe('答我们问的', () => {
  const TEN_AM = '2027-01-04 10:00';
  const ONE_AM = '2027-01-06 01:00';
  it.each([
    [TEN_AM, '每天6点提醒我跑步', '早上六点', '01-05 06:00', true],
    [TEN_AM, '明天三点提醒我开会', '下午三点', '01-05 15:00', false],
    [ONE_AM, '明天下午三点提醒我开会', '今天', '01-06 15:00', false],
    [ONE_AM, '明天八点提醒我出门', '今天', '01-06 08:00', false],
    [TEN_AM, '提醒我买牛奶', '四点', '01-04 16:00', false],
    [TEN_AM, '提醒我买牛奶', '改成明天下午四点吧', '01-05 16:00', false],
    [TEN_AM, '提醒我买牛奶', '半小时后', '01-04 10:30', false],
    [TEN_AM, '十二点提醒我睡觉', '', '01-05 00:00', false],
    [TEN_AM, '提醒我买牛奶', '算了', null, false],
    [TEN_AM, '明天三点提醒我开会', '下午的', '01-05 15:00', false],
    [TEN_AM, '提醒我买牛奶', '四点吧', '01-04 16:00', false],
    ['2027-01-04 13:00', '12点提醒我吃药', '晚上', '01-05 00:00', false],
  ])('%s %s / %s', async (now, ask, reply, when, repeats) => {
    at(bj(now));
    const { buttons } = await say(ask);
    if (reply) {
      expect(buttons.length).toBeGreaterThan(1);
      await say(reply);
    }
    const [item] = await todos();
    expect(item && [new Date(item.remindAt! + 8 * HOUR).toISOString().slice(5, 16).replace('T', ' '), item.repeat !== null]).toEqual(when === null ? undefined : [when, repeats]);
  });

  it('正在问新的一件时，“刚才那个不要了”“改成四点”说的不是以前那条；中间说过别的也不猜', async () => {
    await say('明天下午三点提醒我开会');
    await say('提醒我买牛奶');
    expect((await say('刚才那个不要了')).text).toBe('好，不设了。');
    expect((await say('刚才那个不要了')).text).toBe('AI 来答');
    expect((await todos()).map((x) => x.text)).toEqual(['开会']);
    await say('提醒我买牛奶');
    await say('改成四点');
    expect((await todos()).map((x) => [x.text, x.remindAt])).toEqual([['买牛奶', bj('2027-01-04 16:00')], ['开会', bj('2027-01-05 15:00')]]);
  });

  it('按钮放久了才点：时间已经过了就不设', async () => {
    const { buttons } = await say('提醒我买牛奶');
    at(bj('2027-01-04 21:00'));
    expect((await tap(buttons[1])).text).toContain('已经过了，没有设');
    expect(await todos()).toEqual([]);
  });
});

describe('接着说', () => {
  it.each(['不是五点', '不是后天', '不是每天', '开会没做完', '开会还没搞定了', '明天完成', '开会别取消', '开会不要取消', '先别删了', '别取消开会', '开会完成了吗', '晚两天再看吧', '开会可能取消了', '开会要是做完了'])('不照着改：%s', async (text) => {
    await say('明天下午三点提醒我开会');
    await say(text);
    expect(await one()).toMatchObject({ text: '开会', seq: 1, state: 'open' });
    expect(replies.at(-1)!.buttons).toEqual([]);
  });

  it('问了时间没答，后来又设了别的、又叫过，说的就不是那一问', async () => {
    await say('提醒我买牛奶');
    await say('明天下午三点提醒我开会');
    await say('改成四点');
    expect((await todos()).map((x) => [x.text, x.remindAt])).toEqual([['开会', bj('2027-01-05 16:00')]]);
    expect((await say('刚才那个不要了')).text).toBe('删掉了：开会');
    await say('下午三点提醒我开会');
    at(bj('2027-01-04 14:59'));
    await say('提醒我交电费');
    await minute(bj('2027-01-04 15:00'));
    await say('半小时后');
    expect((await todos()).map((x) => x.text)).toEqual(['开会']);
    expect((await one()).remindAt! - bj('2027-01-04 15:30')).toBeLessThan(100);
  });

  it('叫过以后说“明天这个时候再叫我”；说“吃了”而叫的是开会，先问', async () => {
    await say('今晚八点提醒我吃药');
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    expect((await say('吃了')).buttons.map((b) => b.text)).toEqual(['开会', '吃药']);
    at(bj('2027-01-04 15:10'));
    await say('明天这个时候再叫我');
    expect((await todos()).map((x) => [x.text, x.remindAt])).toEqual([['吃药', bj('2027-01-04 20:00')], ['开会', bj('2027-01-05 15:10')]]);
    await say('开会推迟一小时');
    expect((await todos())[1].remindAt! - bj('2027-01-05 16:10')).toBeLessThan(100);
  });

  it('刚排上还没发出去时选了别催，这次照样叫；改到晚上十二点是那天的半夜', async () => {
    await say('下午三点提醒我开会');
    at(bj('2027-01-04 15:00'));
    await due.queueDueItems(Date.now());
    await say('这条别催');
    calls = [];
    await deliver();
    expect(calls.map((x) => x.text)).toEqual(['⏰ 开会']);
    expect((await one()).remindAt).toBeNull();
    await say('后天下午三点提醒我抢票');
    await say('改成十二点');
    expect((await todos())[0].remindAt).toBe(bj('2027-01-06 12:00'));
    await say('改成晚上十二点');
    expect((await todos())[0].remindAt).toBe(bj('2027-01-07 00:00'));
  });


  it('引用的那条已经做完，不会算到别的头上', async () => {
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    await say('好了');
    await say('下午四点提醒我接孩子');
    await minute(bj('2027-01-04 16:00'));
    await quote('做完了', '⏰ 开会');
    await quote('这条不要了', '⏰ 开会');
    expect((await todos()).map((x) => x.text)).toEqual(['接孩子']);
  });

  it('还没到点的说晚一小时，从原来的时间往后推；推迟、提前、说出名字的改和删', async () => {
    const { text } = await say('明天下午三点提醒我开会');
    await quote('晚一小时', text);
    expect((await one()).remindAt).toBe(bj('2027-01-05 16:00'));
    await say('提前半小时');
    expect((await one()).remindAt).toBe(bj('2027-01-05 15:30'));
    await say('不对，是四点');
    expect((await one()).remindAt).toBe(bj('2027-01-05 16:00'));
    await say('改成每天');
    expect(await one()).toMatchObject({ remindAt: bj('2027-01-05 16:00'), nextAt: bj('2027-01-06 16:00') });
    const { buttons } = await say('取消开会');
    expect(await todos()).toHaveLength(1);
    await tap(buttons[0]);
    expect(await todos()).toEqual([]);
    await say('明天下午三点提醒我交表');
    expect((await say('改成十点')).buttons.map((b) => b.text)).toEqual(['上午10:00', '晚上10:00']);
    expect((await say('交表做完了')).text).toBe('好，做完了：交表');
    await say('明天下午三点提醒我交表');
    expect((await say('交表不要了')).text).toBe('删掉了：交表');
    expect(ai.asked).toEqual([]);
  });

  it('先后两条同时到点，只说“做完了”要问是哪件；“好的”不算做完', async () => {
    await say('下午三点提醒我开会');
    await say('下午三点提醒我接孩子');
    await minute(bj('2027-01-04 15:00'));
    expect((await say('好的')).text).toContain('做完了说一声');
    expect((await say('做完了')).buttons).toHaveLength(2);
    await say('半小时后');
    expect((await todos()).map((x) => Math.round((x.remindAt! - bj('2027-01-04 15:30')) / MINUTE))).toEqual([0, 0]);
    await say('都做完了');
    expect(await todos()).toEqual([]);
  });

  it('改成六点、刚才那个不要了、我还有什么事', async () => {
    await say('明天下午三点提醒我开会');
    expect((await say('改成六点')).text).toBe('改好了，明天（1月5日 周二）晚上6:00 叫你：开会');
    await say('改到后天');
    expect((await one()).remindAt).toBe(bj('2027-01-06 18:00'));
    await say('每月10号还信用卡');
    await say('把开会改到周五上午十点');
    expect((await say('我还有什么事')).text).toBe('· 开会：1月8日 周五 上午10:00\n· 还信用卡：每月10号早上9:00（下次 1月10日 周日）');
    expect((await say('刚才那个不要了')).text).toBe('AI 来答');
    await say('把开会改到周五上午九点');
    expect((await say('刚才那个不要了')).text).toBe('删掉了：开会');
    expect((await say('明天有什么安排')).text).toContain('没有要做的');
    ai.asked = [];
    await say('每天早上8点提醒我吃药');
    await say('改成九点');
    expect((await todos()).find((x) => x.text === '吃药')).toMatchObject({ remindAt: bj('2027-01-05 09:00'), nextAt: bj('2027-01-06 09:00'), repeat: { time: '09:00' } });
    expect(ai.asked).toEqual([]);
  });

  it('同一句说两遍只设一条；重复的也一样，时间不同的照设', async () => {
    await say('明天下午三点提醒我开会');
    expect((await say('明天下午三点提醒我开会')).text).toBe('这条已经设过了，没有再设一遍。明天（1月5日 周二）下午3:00 叫你：开会');
    await say('每天早上8点提醒我吃药');
    expect((await say('每天早上8点提醒我吃药')).text).toContain('已经设过了');
    at(bj('2027-01-05 10:00'));
    expect((await say('每天早上8点提醒我吃药')).text).toContain('已经设过了');
    at(TEN);
    await say('每年3月3日提醒我买蛋糕');
    await say('每年6月5日提醒我买蛋糕');
    expect((await todos()).filter((x) => x.text === '买蛋糕')).toHaveLength(2);
    // 说法多了“一直催”的，改的是原来那条
    ai.answers = [call('add_reminder', { text: '开会', date: '2027-01-05', time: '15:00', nag: 'on' }), { content: '' }];
    await say('明天下午三点那个会帮我安排一下，没去就一直催');
    expect((await todos()).filter((x) => x.text === '开会')).toMatchObject([{ nag: 'on' }]);
    await say('明天下午四点提醒我开会');
    expect(await todos()).toHaveLength(5);
  });

  it('“早上吃药”说的是早上那件', async () => {
    await say('每天早上8点提醒我吃药');
    await say('每天晚上8点提醒我吃药');
    const asked = await say('取消早上吃药的提醒');
    expect(asked.buttons.map((b) => b.text)).toEqual(['删掉', '留着']);
    await tap(asked.buttons[0]);
    expect((await todos()).map((x) => x.repeat)).toMatchObject([{ time: '20:00' }]);
  });

  it('一起叫的几件里，“吃了”只对得上一件的就是它', async () => {
    await say('下午三点提醒我吃药');
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    expect((await say('吃了')).text).toBe('好，做完了：吃药');
    expect((await todos()).map((x) => x.text)).toEqual(['开会']);
  });

  it('推迟到截止以后要说一声；来得及的不说', async () => {
    await items.addItem(person.id, 'x', { kind: 'todo', text: '交回执（1月5日截止）', occurrenceAt: bj('2027-01-04 20:00'), remindAt: bj('2027-01-04 20:00') });
    const [call] = await minute(bj('2027-01-04 20:00'));
    expect((await tap(call.buttons[1])).text).not.toContain('截止，');
    const [again] = await minute(bj('2027-01-04 21:00'));
    expect((await tap(again.buttons[2])).text).toMatch(/明天（1月5日 周二）晚上8:00 再叫你.*\n⚠️ 这件事.*截止，那时可能来不及了/);
  });

  it.each([
    ['周五前交表', '2027-01-08'], ['下周一之前交表', '2027-01-11'], ['15号截止报名', '2027-01-15'], ['3号前还书', '2027-02-03'], ['最晚明天还书', '2027-01-05'],
    ['1月2日前交税', '2028-01-02'], ['明天下午5点前交作业', '2027-01-05'], ['周五开会', null], ['吃饭前洗手', null], ['提前 3 天订票', null],
    ['明天前往北京', null], ['周五前端评审', null], ['1月5日前后订票', null],
  ])('截止日：%s', async (text, date) => {
    const { deadlineIn } = await import('@/lib/assistant/todo/deadline');
    expect(deadlineIn(text, '2027-01-04')).toBe(date);
  });

  it('到点叫，没理会半小时后再叫一次，然后不再叫；“好了”算做完', async () => {
    await say('下午三点提醒我开会');
    const [first] = await minute(bj('2027-01-04 15:00'));
    expect(first.text).toBe('⏰ 开会');
    expect(first.buttons.map((b) => b.text)).toEqual(['做完了', '晚一小时', '明天再说']);
    expect(await pass(bj('2027-01-04 15:01'), bj('2027-01-06 15:01'), 29 * MINUTE)).toEqual([expect.stringMatching(/15:30 ⏰ 再叫你一次：开会$/)]);
    expect((await say('我还有什么事')).text).toContain('还没做完');
    at(bj('2027-01-04 16:00'));
    expect((await say('好了')).text).toBe('好，做完了：开会');
    expect(await todos()).toEqual([]);
    // 再点旧按钮，不会出错
    expect((await tap(first.buttons[0])).text).toContain('已经做完');
    await say('好了');
    expect(replies.at(-1)!.text).toBe('AI 来答');
  });

  it.each(['推迟一小时', '晚一小时', '晚一个小时吧'])('刚设好还没叫过，说“%s”：改的是时间，不说“再叫你”', async (text) => {
    expect((await say('晚一小时')).text).toBe('现在没有在叫你的。');
    await say('下午三点提醒我开会');
    expect((await say(text)).text).toBe('改好了，今天（1月4日 周一）下午4:00 叫你：开会');
    expect((await minute(bj('2027-01-04 16:00'))).map((x) => x.text)).toEqual(['⏰ 开会']);
    expect((await say('晚一小时')).text).toContain('下午5:00 再叫你');
    expect((await minute(bj('2027-01-04 17:00'))).map((x) => x.text)).toEqual(['⏰ 再叫你一次：开会']);
  });

  it('到了时间还没来得及叫就推迟，也不算叫过；每天的只挪这一次', async () => {
    await say('下午三点提醒我开会');
    at(bj('2027-01-04 15:00') + 20_000);
    expect((await say('推迟两小时')).text).toBe('改好了，今天（1月4日 周一）下午5:00 叫你：开会');
    expect((await minute(bj('2027-01-04 17:01'))).map((x) => x.text)).toEqual(['⏰ 开会']);
    await say('做完了');
    await say('每天下午六点提醒我吃药');
    at(bj('2027-01-04 18:00') + 20_000);
    await say('推迟两小时');
    expect((await minute(bj('2027-01-04 20:01'))).map((x) => x.text)).toEqual(['⏰ 吃药']);
    await say('做完了');
    expect(await one()).toMatchObject({ remindAt: bj('2027-01-05 18:00') });
  });

  it('一直说中文的人回一个“ok”“STOP”，也用中文回；说英文的还是英文', async () => {
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    expect((await say('ok')).text).toContain('做完了说一声');
    expect((await say('done')).text).toBe('好，做完了：开会');
    await say('remind me to call mom at 5pm');
    await minute(bj('2027-01-04 17:00'));
    expect((await say('ok')).text).toContain('Say “done”');
    await say('what does 谢谢 mean');
    expect((await say('done')).text).toBe('Nice, done: call mom');
    // 换语言只管“ok”这类，时间和按钮上的名字照旧认
    await say('提醒我开会');
    expect((await say('5pm')).text).toContain('5:00');
    await minute(bj('2027-01-05 17:00'));
    expect((await say('ok')).text).toContain('做完了说一声');
    await say('Спасибо большое');
    expect((await say('ok')).text).toContain('Say “done”');
  });

  it('前面叫过一件没做完，又刚设了一件：“推迟一小时”是刚设的，“晚一小时”是按钮', async () => {
    await say('十一点提醒我吃药');
    await minute(bj('2027-01-04 11:00'));
    at(bj('2027-01-04 14:00'));
    await say('下午六点提醒我开会');
    expect((await say('推迟一小时')).text).toBe('改好了，今天（1月4日 周一）晚上7:00 叫你：开会');
    expect((await say('推迟两小时')).text).toContain('晚上9:00 叫你：开会');
    expect((await say('晚一小时')).text).toContain('下午3:00 再叫你：吃药');
    await say('每天下午六点提醒我跑步');
    ai.answers = [call('change_reminder', { which: 'last', do: 'later', in_minutes: 60 }), { content: '' }];
    expect((await say('这个往后放一个钟头吧好不')).text).toContain('跑步');
  });

  it('每天的那件刚做完，“推迟一小时”说的是一起叫的另一件', async () => {
    await say('每天下午三点提醒我吃药');
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    await say('吃药做完了');
    expect((await say('推迟一小时')).text).toContain('再叫你：开会');
  });

  it('昨天那次没做完，今天的刚到还没叫就推迟：推迟今天的，明天照旧', async () => {
    await say('每天下午六点提醒我吃药');
    await minute(bj('2027-01-04 18:00'));
    await minute(bj('2027-01-04 18:30'));
    at(bj('2027-01-05 18:00') + 20_000);
    expect((await say('推迟一小时')).text).toContain('叫你：吃药');
    expect(await one()).toMatchObject({ occurrenceAt: bj('2027-01-05 19:00') + 20_000, remindAt: bj('2027-01-05 19:00') + 20_000, nextAt: bj('2027-01-06 18:00') });
    expect((await minute(bj('2027-01-05 18:01'))).length).toBe(0);
    expect((await minute(bj('2027-01-05 19:01'))).map((x) => x.text)).toEqual(['⏰ 吃药']);
    await say('做完了');
    expect((await one()).remindAt).toBe(bj('2027-01-06 18:00'));
  });

  it('自己定的时间夜里也准时，再叫的那次顺延到早上八点', async () => {
    await say('今晚十一点提醒我关灯');
    expect(await pass(bj('2027-01-04 22:00'), bj('2027-01-05 12:00'))).toEqual(['01-04 23:00 ⏰ 关灯', '01-05 08:00 ⏰ 再叫你一次：关灯']);
  });

  it('晚一小时，再晚一小时，明天再说；同一次的旧按钮也能点', async () => {
    await say('下午三点提醒我开会');
    const [first] = await minute(bj('2027-01-04 15:00'));
    await tap(first.buttons[1]);
    expect(await minute(bj('2027-01-04 15:30'))).toEqual([]);
    const [second] = await minute(bj('2027-01-04 16:00') + MINUTE);
    expect(second.text).toBe('⏰ 再叫你一次：开会');
    expect((await tap(second.buttons[1])).text).toContain('下午5:01');
    expect((await tap(first.buttons[2])).text).toBe('好，明天（1月5日 周二）下午3:00 再叫你：开会');
    expect(await pass(bj('2027-01-04 17:01'), bj('2027-01-05 14:59'))).toEqual([]);
    await tap(first.buttons[0]);
    expect(await todos()).toEqual([]);
  });

  it('别催、一直催：一小时一次，一天最多五次，夜里不响', async () => {
    await say('下午三点提醒我交表');
    await say('这条别催');
    expect(await pass(bj('2027-01-04 15:00'), bj('2027-01-05 15:00'))).toEqual(['01-04 15:00 ⏰ 交表']);
    at(bj('2027-01-04 15:10'));
    await say('一直催到我做完');
    const all = await pass(bj('2027-01-04 15:30'), bj('2027-01-05 20:00'), 10 * MINUTE);
    expect(all.filter((x) => x.startsWith('01-04'))).toHaveLength(5);
    expect(all.filter((x) => x.startsWith('01-05'))).toHaveLength(5);
    expect(all.find((x) => x.startsWith('01-05'))).toContain('08:00');
    const [last] = await minute(bj('2027-01-06 08:00'));
    await tap(last.buttons.find((b) => b.text === '别再催')!);
    expect(await pass(bj('2027-01-06 08:30'), bj('2027-01-07 12:00'))).toEqual([]);
  });

  it('重复的：做完等下一次，没做完并到下一次，旧按钮完不成新的一次', async () => {
    await say('每天早上8点提醒我吃药');
    const [first] = await minute(bj('2027-01-05 08:00'));
    expect(await pass(bj('2027-01-05 08:30'), bj('2027-01-06 07:30'))).toEqual(['01-05 08:30 ⏰ 再叫你一次：吃药']);
    const [second] = await minute(bj('2027-01-06 08:00'));
    expect(second.text).toBe('⏰ 吃药');
    expect((await tap(first.buttons[0])).text).toContain('没有动它');
    expect((await tap(second.buttons[0])).text).toBe('好，这次做完了：吃药\n每天早上8:00（下次 1月7日 周四）');
    expect(await pass(bj('2027-01-06 08:30'), bj('2027-01-07 07:30'))).toEqual([]);
    expect(await minute(bj('2027-01-07 08:00'))).toHaveLength(1);
  });

  it('停机三天：重复的只叫一次，晚了多久按最近那次算；几件合成一条，可以一件件完成', async () => {
    await say('每天早上8点提醒我吃药');
    await say('明天下午三点提醒我开会');
    const [late, ...more] = await minute(bj('2027-01-07 10:00'));
    expect(more).toEqual([]);
    expect(late.text).toBe('⏰ 刚才没能准时叫你：\n· 吃药（晚了2小时）\n· 开会（晚了43小时）');
    expect(late.buttons.map((b) => b.text)).toEqual(['✓ 吃药', '✓ 开会', '都做完了']);
    expect((await one()).nextAt).toBe(bj('2027-01-08 08:00'));
    expect((await say('做完了')).buttons.map((b) => b.text)).toEqual(['吃药', '开会']);
    // 没有编号的平台，说出按钮上的字
    await say('✓ 开会');
    expect((await todos()).map((x) => x.text)).toEqual(['吃药']);
    await tap(late.buttons[2]);
    expect((await one()).remindAt).toBe(bj('2027-01-08 08:00'));
  });

  it('引用哪条就是哪条', async () => {
    await say('下午三点提醒我开会');
    await say('下午三点提醒我接孩子');
    await minute(bj('2027-01-04 15:00'));
    await quote('做完了', '⏰ 开会');
    expect((await todos()).map((x) => x.text)).toEqual(['接孩子']);
  });

  it('叫过之后说“20分钟后再叫我”，推迟的是这一件', async () => {
    await say('下午三点提醒我开会');
    await minute(bj('2027-01-04 15:00'));
    await say('20分钟后再叫我');
    expect(await todos()).toHaveLength(1);
    expect((await one()).remindAt! - bj('2027-01-04 15:20')).toBeLessThan(100);
  });
});

describe('AI 来填', () => {
  it('截止日前一天晚上叫；重复到哪天为止；写错和过去的时间退回去让它问', async () => {
    ai.answers = [call('add_reminder', { text: '交 120 元（周五截止）', deadline: '2027-01-08' }), { content: '' }];
    expect((await say('周五前要交120块班费，到时候叫我一声')).text).toContain('1月7日 周四 晚上8:00');
    ai.answers = [call('add_reminder', { text: '开会', time: '14:00', repeat: { unit: 'week', every: 2, weekdays: [3], until: '2027-06-30' } }), { content: '' }];
    expect((await say('每两周的周三两点开会，到六月底为止')).text).toBe('设好了，每两周的周三下午2:00，到6月30日 周三为止（下次 1月6日 周三） 叫你：开会');
    for (const args of [{ text: 'x', date: '2027-01-01' }, { text: 'x', date: '2027-02-30' }, { text: 'x' }, { text: 'x', time: '9点' }, { text: 'x', repeat: { unit: 'hour' } }, { date: '2027-01-08' }]) {
      ai.answers = [call('add_reminder', args), { content: '你想什么时候？' }];
      expect((await say('帮我安排一件事')).text).toBe('你想什么时候？');
    }
    expect(await todos()).toHaveLength(2);
  });

  it('按他说的几个字找是哪条；几条都像就让他选；删掉要点一下', async () => {
    await say('每天早上8点提醒我吃药');
    await say('明天下午三点提醒我开项目会');
    await say('后天下午三点提醒我开部门会');
    ai.answers = [call('change_reminder', { which: '吃药', do: 'change', date: '2027-01-05', time: '10:00', only_this: true }), { content: '' }];
    await say('明天那次吃药晚点，十点吧');
    expect((await todos()).find((x) => x.text === '吃药')).toMatchObject({ remindAt: bj('2027-01-05 10:00'), nextAt: bj('2027-01-06 08:00'), repeat: { time: '08:00' } });
    ai.answers = [call('change_reminder', { which: '开会', do: 'change', time: '16:00' }), { content: '' }];
    const { buttons } = await say('开会那个往后一个小时');
    expect(buttons.map((b) => b.text)).toEqual(['开项目会', '开部门会']);
    await tap(buttons[1]);
    expect((await todos()).find((x) => x.text === '开部门会')!.remindAt).toBe(bj('2027-01-06 16:00'));
    ai.answers = [call('change_reminder', { which: '项目会', do: 'delete' }), { content: '' }];
    const ask = await say('项目会那个帮我去掉');
    expect(await todos()).toHaveLength(3);
    await tap(ask.buttons[0]);
    expect(await todos()).toHaveLength(2);
    ai.answers = [call('change_reminder', { which: '游泳', do: 'delete' }), { content: '没有游泳这个提醒。' }];
    expect((await say('游泳那个帮我去掉')).text).toBe('没有游泳这个提醒。');
  });

  it('一句话里换时区又设提醒按新时区；一件没设成时带上它问的；一次删两件合成一问；只有几分像的先问', async () => {
    ai.answers = [call('set_timezone', { timezone: 'Asia/Tokyo' }), call('add_reminder', { text: '起床', date: '2027-01-05', time: '08:00' }), { content: '' }];
    expect((await say('我到东京了，明早八点叫我起来')).text).toContain('明天（1月5日 周二）早上8:00');
    expect((await one()).remindAt).toBe(bj('2027-01-05 07:00'));
    ai.answers = [call('add_reminder', { text: '买牛肉', date: '2027-01-06' }), call('add_reminder', { text: '寄信', date: '2027-01-01' }), { content: '牛肉设好了，寄信那天已经过了，改到哪天？' }];
    expect((await say('周三买牛肉，一号寄信')).text).toMatch(/买牛肉[\s\S]*\n寄信那天已经过了，改到哪天？$/);
    ai.answers = [call('change_reminder', { which: '买牛奶', do: 'done' }), { content: '' }];
    expect((await say('牛奶已经买回来了')).buttons.map((b) => b.text)).toEqual(['买牛肉']);
    ai.answers = [call('change_reminder', { which: '起床', do: 'delete' }), call('change_reminder', { which: '买牛肉', do: 'delete' }), { content: '' }];
    const { text, buttons } = await say('起床和牛肉那两个都帮我去掉');
    expect([text, buttons.length]).toEqual(['要删掉这 2 件吗？\n· 起床\n· 买牛肉', 2]);
    await say('删掉');
    expect(await todos()).toEqual([]);
  });

  it('没到点的推迟从原定的时间算；挪到下一次以后的并到下一次；换时区不动单独挪过的和提前做完的', async () => {
    await say('明天下午三点提醒我开会');
    ai.answers = [call('change_reminder', { which: '开会', do: 'later', in_minutes: 60 }), { content: '' }];
    await say('那个会往后挪一个钟');
    expect((await one()).remindAt).toBe(bj('2027-01-05 16:00'));
    await say('每天早上8点提醒我吃药');
    ai.answers = [call('change_reminder', { which: '吃药', do: 'change', date: '2027-01-06', time: '10:00', only_this: true }), { content: '' }];
    await say('吃药那次挪到后天十点');
    const pill = async () => (await todos()).find((x) => x.text === '吃药');
    expect(await pill()).toMatchObject({ occurrenceAt: bj('2027-01-06 08:00'), remindAt: bj('2027-01-06 08:00'), nextAt: bj('2027-01-07 08:00') });
    await home.PATCH(req('PATCH', { timezone: 'Asia/Tokyo' }), routeOf(''));
    expect(await pill()).toMatchObject({ remindAt: bj('2027-01-06 07:00'), nextAt: bj('2027-01-07 07:00') });
  });

  it('提前过的那次换了时区也只叫一遍；网页同时改时间和催不催，没发出去的那次不再发', async () => {
    await say('每天早上8点提醒我吃药');
    ai.answers = [call('change_reminder', { which: '吃药', do: 'change', date: '2027-01-05', time: '06:00', only_this: true }), { content: '' }];
    await say('明天吃药那次提前到六点');
    await home.PATCH(req('PATCH', { timezone: 'Asia/Tokyo' }), routeOf(''));
    expect(await one()).toMatchObject({ remindAt: bj('2027-01-05 06:00'), nextAt: bj('2027-01-06 07:00') });
    at(bj('2027-01-05 06:00'));
    await due.queueDueItems(Date.now());
    const { id, seq } = await one();
    expect((await itemRoute.PATCH(req('PATCH', { seq, nag: 'on', when: { date: '2027-01-08', time: '09:00' } }), routeOf(id))).status).toBe(200);
    calls = [];
    await deliver();
    expect(calls).toEqual([]);
  });

  it('其实还没做完；换时区；转来的内容拿不到会改东西的工具', async () => {
    await say('每天早上8点提醒我吃药');
    await say('下午三点提醒我开会');
    const [c] = await minute(bj('2027-01-04 15:00'));
    await tap(c.buttons[0]);
    ai.answers = [call('change_reminder', { which: 'last', do: 'undone' }), { content: '' }];
    expect((await say('不对，刚才点错了')).text).toContain('还没做完');
    expect((await todos())[0].text).toBe('开会');
    ai.answers = [call('set_timezone', { timezone: 'Asia/Tokyo' }), { content: '' }];
    expect((await say('我到东京了')).text).toContain('下午4:00');
    const [meet, pill] = await todos();
    expect(pill.remindAt).toBe(bj('2027-01-05 07:00'));
    expect(meet.remindAt).toBeGreaterThan(bj('2027-01-04 15:29'));
    ai.asked = [];
    await send({ content: [{ type: 'text', data: { text: '明天下午三点提醒我开会' } }], forwarded: {} } as never);
    expect(ai.asked[0].tools!.map((x) => x.function.name)).toEqual(['find_notes', 'delete_note', 'list_reminders']);
  });
});

it('网页上改、做完、删；旧页面改不动新的；密码不存', async () => {
  await say('每天早上8点提醒我吃药');
  const { items: shown } = await (await listRoute.GET(new NextRequest('http://t/api?kind=todo'), routeOf(''))).json();
  const [{ id, seq }] = shown;
  const patch = async (body: object) => itemRoute.PATCH(req('PATCH', body), routeOf(id));
  expect((await patch({ seq, text: '吃维生素', when: { time: '09:30', repeat: { unit: 'week', weekdays: [1, 3] } } })).status).toBe(200);
  expect(await one()).toMatchObject({ text: '吃维生素', remindAt: bj('2027-01-06 09:30'), nextAt: bj('2027-01-11 09:30') });
  expect((await patch({ seq, text: '旧的' })).status).toBe(409);
  const now = (await one()).seq;
  expect((await patch({ seq: now, when: { date: '2027-01-01', time: '09:00' } })).status).toBe(400);
  expect((await patch({ seq: now, text: '密码是 abcd1234' })).status).toBe(400);
  expect((await patch({ seq: now, nag: 'on' })).status).toBe(200);
  expect((await patch({ seq: now + 1, done: true })).status).toBe(200);
  expect(await one()).toMatchObject({ nag: 'on', remindAt: bj('2027-01-11 09:30') });
  await home.PATCH(req('PATCH', { timezone: 'Asia/Tokyo' }), routeOf(''));
  // 提前做完的那次不会因为换时区又叫
  expect((await one()).remindAt).toBe(bj('2027-01-11 08:30'));
});

it('每月31号落在当月最后一天；夏令时跳过的时刻顺延，多出来的一小时只叫一次', () => {
  const r: Repeating = { repeat: { unit: 'month', every: 1, time: '09:00', from: '2027-01-04' }, anchorDay: 31 };
  const days: string[] = [];
  for (let t = startOf(r, ZONE, TEN)!.remindAt, i = 0; i < 4; i++, t = nextOf(r, ZONE, t)!) days.push(sayTime(t, ZONE, TEN, true).split(' ')[0]);
  expect(days).toEqual(['1月31日', '2月28日', '3月31日', '4月30日']);
  const ny = 'America/New_York';
  expect(new Date(zonedTime('2027-03-14', '02:30', ny)!).toISOString()).toBe('2027-03-14T07:30:00.000Z');
  const daily: Repeating = { repeat: { unit: 'day', every: 1, time: '01:30', from: '2027-11-06' }, anchorDay: null };
  const first = nextOf(daily, ny, Date.parse('2027-11-07T00:00:00Z'))!;
  expect([first, nextOf(daily, ny, first)!].map((t) => new Date(t).toISOString())).toEqual(['2027-11-07T05:30:00.000Z', '2027-11-08T06:30:00.000Z']);
  const leap: Repeating = { repeat: { unit: 'year', every: 1, time: '09:00', from: '2028-02-29' }, anchorDay: null };
  expect(sayTime(nextOf(leap, ZONE, bj('2028-03-01 00:00'))!, ZONE, TEN, true)).toBe('2029年2月28日 周三 早上9:00');
});
