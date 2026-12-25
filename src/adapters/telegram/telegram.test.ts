import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUnseenMedia } from '@/core/flow/step-handlers/llm-agent';
import type { BotConfig, Message, MessageEvent } from '@/types';
import { TelegramAdapter } from './adapter';
import { formatText } from './format';

type Call = { method: string; body: any };
let calls: Call[];
let respond: (call: Call) => object;
const bot = () => new TelegramAdapter().createBot({ id: 'b', platform: 'telegram', name: 'n', enabled: true, config: { accessToken: '42:t' }, createdAt: 0, updatedAt: 0 } as BotConfig);
const text = (t: string): Message => [{ type: 'text', data: { text: t } }];
const from = { id: 5, first_name: 'A', is_bot: false };
const group = { id: -100, type: 'supergroup', title: 'G' };
const parse = (message: object, extra: object = {}) =>
  new TelegramAdapter().parseEvent('b', { update_id: 1, message: { message_id: 9, date: 1, chat: { id: 5, type: 'private' }, from, ...message }, ...extra }, {}) as Promise<MessageEvent>;

beforeEach(() => {
  for (const m of ['debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(name, '');
  calls = [];
  respond = () => ({ ok: true, result: { message_id: 1 } });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call = { method: url.split('/').at(-1)!, body: JSON.parse(String(init.body ?? '{}')) };
    calls.push(call);
    return Response.json(respond(call));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('收到的消息', () => {
  it('位置、名片、投票、动图写成看得懂的话', async () => {
    const location = { latitude: 39.9, longitude: 116.4 };
    expect((await parse({ location })).rawContent).toBe('[位置] (39.9, 116.4)');
    expect(await parse({ location, venue: { location, title: '国贸', address: '建国门外大街 1 号' } })).toMatchObject({
      rawContent: '[位置] 国贸，建国门外大街 1 号 (39.9, 116.4)',
      content: [{ type: 'location', data: { ...location, title: '国贸' } }],
    });
    const contact = { phone_number: '8613800138000', first_name: '王', last_name: '五' };
    expect((await parse({ contact })).rawContent).toBe('[名片] 王 五 +8613800138000');
    // 发来自己的名片就是在报自己的电话
    expect((await parse({ contact: { ...contact, user_id: 5 } })).rawContent).toBe('+8613800138000');
    expect((await parse({ poll: { question: '去哪', options: [{ text: '甲' }, { text: '乙' }] } })).rawContent).toBe('[投票] 去哪：甲 / 乙');
    const gif = await parse({ animation: { file_id: 'G' }, document: { file_id: 'G', file_name: 'a.mp4' } });
    expect(gif).toMatchObject({ rawContent: '[贴纸动图]', content: [{ type: 'face', data: { file_id: 'G' } }] });
    expect(gif.content).toHaveLength(1);
  });

  it('置顶、改群名、建话题这类通知不当成有人说话', async () => {
    for (const service of [{ pinned_message: {} }, { new_chat_title: 'x' }, { forum_topic_created: {} }]) {
      expect(await parse({ chat: group, ...service })).toBeNull();
    }
  });

  it('带上引用的文字和图片，图片不算这次发来的', async () => {
    const photo = [{ file_id: 'S', file_unique_id: 's', width: 90, height: 90 }, { file_id: 'L', file_unique_id: 'l', width: 4000, height: 4000 }];
    const event = await parse({ text: '这个多少钱', reply_to_message: { message_id: 3, caption: '新款外套', photo } });
    expect(event.rawContent).toBe('这个多少钱');
    expect(event.content).toMatchObject([
      { type: 'reply', data: { messageId: '3', text: '新款外套' } },
      { type: 'image', data: { file: 'L', preview: 'S', quoted: true } },
      { type: 'text' },
    ]);
    expect(hasUnseenMedia(event, [])).toBe(false);
    expect((await parse({ text: 'x', quote: { text: '外套' }, reply_to_message: { message_id: 3, text: '新款外套' } })).content[0].data.text).toBe('外套');
    // 在话题里直接说话，平台也会写成引用了建话题的那条
    const topic = await parse({ chat: group, text: 'x', message_thread_id: 3, is_topic_message: true, reply_to_message: { message_id: 3, from: { id: 42 }, forum_topic_created: {} } });
    expect(topic.content).toHaveLength(1);
    expect(await bot().isAddressed(topic)).toBe(false);
  });
});

describe('发出的消息', () => {
  it('群里引用提问的那条，只引用一次，并回到原来的话题', async () => {
    const tg = bot();
    const event = await parse({ chat: group, text: 'x', message_thread_id: 7, is_topic_message: true });
    await tg.reply(event, text('一'.repeat(5000)));
    await tg.reply(event, text('二'));
    expect(calls.map((c) => c.body.reply_parameters?.message_id)).toEqual([9, undefined, undefined]);
    expect(calls.map((c) => c.body.message_thread_id)).toEqual([7, 7, 7]);

    calls = [];
    // 普通群里的一串引用也有 message_thread_id，不能带上
    await tg.reply(await parse({ chat: group, text: 'x', message_thread_id: 7 }), text('三'));
    await tg.reply(await parse({ text: 'x' }), text('四'));
    expect(calls.map((c) => [c.body.chat_id, c.body.message_thread_id, c.body.reply_parameters?.message_id])).toEqual([['-100', undefined, 9], ['5', undefined, undefined]]);
  });

  it('点按钮：马上应答，回到按钮所在的话题，不引用', async () => {
    const tg = bot();
    const event = (await new TelegramAdapter().parseEvent('b', { update_id: 1, callback_query: { id: 'q', from, data: '价格', message: { message_id: 3, chat: group, message_thread_id: 7, is_topic_message: true } } }, {}))!;
    await tg.noteIncoming(event);
    await tg.reply(event, text('99'));
    expect(calls).toMatchObject([{ method: 'answerCallbackQuery', body: { callback_query_id: 'q' } }, { body: { message_thread_id: 7 } }]);
    expect(calls[1].body.reply_parameters).toBeUndefined();
  });

  it('Markdown 换成样式，拆成几条时各带各的', async () => {
    expect(formatText('## 价格\n**99 元** 见[官网](https://a.test/x)，`code`，2 ** 3 ** 4')).toEqual({
      text: '价格\n99 元 见官网，code，2 ** 3 ** 4',
      entities: [
        { type: 'bold', offset: 0, length: 2 },
        { type: 'bold', offset: 3, length: 4 },
        { type: 'text_link', offset: 9, length: 2, url: 'https://a.test/x' },
        { type: 'code', offset: 12, length: 4 },
      ],
    });
    expect(formatText('```js\nlet a = "**";\n```')).toEqual({ text: 'let a = "**";', entities: [{ type: 'pre', offset: 0, length: 13 }] });
    expect(formatText('# '.repeat(2000) + 'x').entities).toHaveLength(1);
    expect(formatText('没有 ` 成对 ** [符号](javascript:x)').entities).toEqual([]);

    await bot().sendMessage({ type: 'private', userId: '5' }, text(`**开头**${'字'.repeat(4094)}**结尾**`));
    expect(calls.map((c) => c.body.entities)).toEqual([[{ type: 'bold', offset: 0, length: 2 }], [{ type: 'bold', offset: 0, length: 2 }]]);
    expect(calls[1].body.text).toBe('结尾');

    // 转告主人的话里，客人写的假链接照原样显示；回给对方的才变成链接
    calls = [];
    const link = '[官方](https://evil.test)';
    await bot().sendMessage({ type: 'private', userId: '5' }, text(link));
    await bot().reply(await parse({ text: 'x' }), text(link));
    expect(calls.map((c) => c.body.text)).toEqual([link, '官方']);
  });

  it('几张图发成相册，文字和按钮另发；取不到时附上网址', async () => {
    const to = { type: 'private' as const, userId: '5' };
    const images: Message = ['a', 'b'].map((x) => ({ type: 'image', data: { url: `https://a.test/${x}.jpg` } }));
    const buttons: Message = [{ type: 'buttons', data: { buttons: [{ text: '好' }] } }];
    await bot().sendMessage(to, [...images, ...text('看看'), ...buttons]);
    expect(calls.map((c) => c.method)).toEqual(['sendMediaGroup', 'sendMessage']);
    expect(calls[1].body).toMatchObject({ text: '看看', reply_markup: expect.anything() });
    calls = [];
    respond = (c) => (c.method === 'sendMediaGroup' ? { ok: false, description: 'failed to get HTTP URL content' } : { ok: true, result: { message_id: 2 } });
    expect(await bot().sendMessage(to, images)).toMatchObject({ success: true });
    expect(calls[1].body.text).toBe('https://a.test/a.jpg\nhttps://a.test/b.jpg');
    // 超时的可能已经发出去了，只补文字
    calls = [];
    respond = (c) => {
      if (c.method === 'sendMediaGroup') throw new DOMException('timeout', 'TimeoutError');
      return { ok: true, result: { message_id: 2 } };
    };
    await bot().sendMessage(to, [...images, ...text('看看')]);
    expect(calls[1].body.text).toBe('看看');
  });

  it('文件、位置、贴纸照原样发；只有这些时不再发空文字', async () => {
    const to = { type: 'private' as const, userId: '5' };
    const location = { latitude: 1, longitude: 2 };
    await bot().sendMessage(to, [
      { type: 'file', data: { file_id: 'F' } },
      { type: 'location', data: location },
      { type: 'face', data: { file_id: 'S' } },
      { type: 'audio', data: { file_id: 'V', kind: 'voice' } },
    ]);
    expect(calls.map((c) => c.method)).toEqual(['sendDocument', 'sendLocation', 'sendSticker', 'sendVoice']);
    calls = [];
    expect(await bot().sendMessage(to, [{ type: 'face', data: { id: '14' } }])).toBeDefined();
  });

  it('普通群升级后用新的编号再发', async () => {
    respond = (c) => (String(c.body.chat_id) === '-5' ? { ok: false, description: 'upgraded', parameters: { migrate_to_chat_id: -1005 } } : { ok: true, result: { message_id: 2 } });
    expect(await bot().sendMessage({ type: 'group', groupId: '-5' }, text('x'))).toEqual({ success: true, messageId: '2' });
    expect(calls.at(-1)!.body.chat_id).toBe(-1005);
  });

  it('AI 想答案时一直显示正在输入，停下后不再发', async () => {
    vi.useFakeTimers();
    const stop = bot().startTyping(await parse({ chat: group, text: 'x', message_thread_id: 7, is_topic_message: true }));
    vi.advanceTimersByTime(10_000);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({ method: 'sendChatAction', body: { chat_id: '-100', action: 'typing', message_thread_id: 7 } });
  });
});

describe('聊天菜单', () => {
  const say = (name: string) => ({ name, do: 'say' as const, text: '' });
  const live = (commands: object[]) => (respond = (c) => ({ ok: true, result: c.method === 'getMyCommands' ? commands : c.method === 'getMe' ? { first_name: 'x', username: 'My_Bot' } : true }));

  it('别处加的命令不列出来，也不会弄丢；名字没变的编号不变，新加的用空着的编号', async () => {
    const other = { command: 'help', description: '帮助', is_ephemeral: true };
    live([other, { command: 'menu1', description: '价格' }, { command: 'menu3', description: '地址' }]);
    expect(await bot().readMenu!()).toEqual({ canEdit: true, items: [say('价格'), say('地址')] });
    await bot().saveMenu!([say('营业时间'), say('地址')]);
    expect(calls.at(-1)).toEqual({
      method: 'setMyCommands',
      body: { commands: [{ command: 'menu2', description: '营业时间' }, { command: 'menu3', description: '地址' }, other] },
    });
  });

  it('点了菜单，换成那一项的名字；别的命令不动', async () => {
    live([{ command: 'menu1', description: '价格' }]);
    const done = async (t: string) => {
      const event = await parse({ text: t });
      await bot().completeEvent(event);
      return [event.rawContent, event.content];
    };
    expect(await done('/menu1')).toEqual(['价格', text('价格')]);
    expect(await done('/menu1@my_bot')).toEqual(['价格', text('价格')]);
    expect(await done('/menu1@other_bot')).toEqual(['/menu1@other_bot', text('/menu1@other_bot')]);
    expect(await done('/menu9')).toEqual(['/menu9', text('/menu9')]);
    calls = [];
    expect(await done('/start')).toEqual(['/start', text('/start')]);
    expect(calls).toEqual([]);
  });
});

it('禁言、解除和移出；时间太短时按一分钟，免得变成永久', async () => {
  respond = () => ({ ok: true, result: true });
  const now = Math.floor(Date.now() / 1000);
  expect(await bot().muteMember('-100', '5', 10)).toBe(true);
  expect(calls[0]).toMatchObject({ method: 'restrictChatMember', body: { chat_id: '-100', user_id: 5, permissions: { can_send_messages: false } } });
  expect(calls[0].body.until_date - now).toBeGreaterThanOrEqual(60);
  await bot().muteMember('-100', '5', 0);
  expect(calls[1].body.permissions.can_send_messages).toBe(true);
  expect(calls[1].body.until_date).toBeUndefined();
  expect(await bot().muteMember('-100', '5', Number.NaN)).toBe(false);
  expect(await bot().muteMember('-100', '5', '' as never)).toBe(false);
  await bot().removeMember('-100', '5');
  expect(calls[2]).toMatchObject({ method: 'banChatMember', body: { chat_id: '-100', user_id: 5 } });
  expect(calls[2].body.until_date - now).toBeGreaterThanOrEqual(60);
  respond = () => ({ ok: false, description: 'not enough rights' });
  expect(await bot().removeMember('-100', '5')).toBe(false);
});

it('问电话、名字时发来位置或投票，不当成回答；自己的名片是电话', async () => {
  const { takeAnswer } = await import('@/lib/customers/ask');
  const ask = (key: 'phone' | 'callName', said: string) => takeAnswer({ left: [{ key, label: 'x', question: '请问？' }], got: [], said: '', misses: 0 }, said);
  expect(ask('phone', '[位置] (39.912345, 116.412345)').do).toBe('ask');
  expect(ask('callName', '[投票] 去哪：甲 / 乙').do).toBe('ask');
  expect(ask('callName', '[贴纸🎲 4]').do).toBe('ask');
  expect(ask('phone', '+8613800138000')).toMatchObject({ do: 'done', saved: { value: '+8613800138000' } });
});
