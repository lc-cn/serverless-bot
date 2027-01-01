import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withExtras, cleanExtras, MAX_TAP_BYTES } from '@/lib/bots/reply-extras';
import { wechatMpPassiveReplyStorage, type WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import type { BotConfig, Message } from '@/types';
import { getKvRedis } from '@/lib/data-layer';
import { DiscordAdapter } from './discord';
import { LineAdapter } from './line';
import { QQAdapter } from './qq';
import { INTERACTION, qqSessionKey } from './qq/session';
import { TelegramAdapter } from './telegram';
import { WechatMpAdapter } from './wechat-mp';

/** 图片和按钮在各平台发成什么样 */

type Call = { url: string; body: any };
let calls: Call[];
let respond: (call: Call) => Response;
const IMAGE = `${'a'.repeat(32)}.jpg`;
const URL_OF_IMAGE = `https://bot.test/api/reply-images/${IMAGE}`;
const BUTTONS = [{ text: '营业时间' }, { text: '官网', url: 'https://shop.test/a?b=1&c=2' }];
const make = (text: string, extras: Parameters<typeof withExtras>[1] = { image: IMAGE, buttons: BUTTONS }): Message =>
  withExtras([{ type: 'text', data: { text } }], extras, (id) => `https://bot.test/api/reply-images/${id}`);
const config = (platform: string, cfg: object) => ({ id: 'b', platform, name: 'n', enabled: true, ownerId: 'u', config: cfg, createdAt: 0, updatedAt: 0 }) as unknown as BotConfig;

beforeEach(() => {
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(name, '');
  vi.stubEnv('KV_BACKEND', 'memory');
  calls = [];
  respond = () => Response.json({ ok: true, id: 'm', file_info: 'FILE', result: { message_id: 1 } });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (/getAppAccessToken|cgi-bin\/stable_token/.test(url)) return Response.json({ access_token: 'tok', expires_in: 7200 });
    const call = { url, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return respond(call);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const telegram = () => new TelegramAdapter().createBot(config('telegram', { accessToken: '1:t' }));
const to = { type: 'private' as const, userId: '5' };
const methods = () => calls.map((c) => c.url.split('/').at(-1));

it('Telegram：图片带文字和按钮发成一条，点文字按钮收到同样的字', async () => {
  expect(await telegram().sendMessage(to, make('你好'))).toMatchObject({ success: true });
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toMatchObject({
    photo: URL_OF_IMAGE,
    caption: '你好',
    reply_markup: { inline_keyboard: [[{ text: '营业时间', callback_data: '营业时间' }, { text: '官网', url: BUTTONS[1].url }]] },
  });
  const event = await new TelegramAdapter().parseEvent(
    'b',
    { update_id: 1, callback_query: { id: 'q', from: { id: 5, first_name: 'A' }, data: '营业时间', message: { message_id: 1, chat: { id: 5, type: 'private' } } } },
    {},
  );
  expect(event).toMatchObject({ type: 'message', rawContent: '营业时间', sender: { userId: '5' } });
});

it('Telegram：文字太长时和图片分开发，按钮只在最后一条；图片取不到时文字照样发', async () => {
  await telegram().sendMessage(to, make('长'.repeat(5000)));
  expect(methods()).toEqual(['sendPhoto', 'sendMessage', 'sendMessage']);
  expect(calls.map((c) => Boolean(c.body.reply_markup))).toEqual([false, false, true]);

  calls = [];
  respond = (c) => Response.json(c.url.endsWith('sendPhoto') ? { ok: false, description: 'failed to get HTTP URL content' } : { ok: true, result: { message_id: 2 } });
  expect(await telegram().sendMessage(to, make('你好'))).toMatchObject({ success: true });
  expect(calls.at(-1)!.body).toMatchObject({ text: `你好\n${URL_OF_IMAGE}`, reply_markup: expect.anything() });
});

it('Discord：图片和按钮放在最后一条，每行最多 5 个', async () => {
  const buttons = Array.from({ length: 6 }, (_, i) => ({ text: `问题${i}` }));
  await new DiscordAdapter().createBot(config('discord', { token: 't' })).sendMessage({ type: 'group', groupId: 'C' }, make('x'.repeat(2001), { image: IMAGE, buttons }));
  expect(calls).toHaveLength(2);
  expect(calls[0].body.components).toBeUndefined();
  expect(calls[1].body).toMatchObject({ embeds: [{ image: { url: URL_OF_IMAGE } }] });
  expect(calls[1].body.components.map((r: any) => r.components.length)).toEqual([5, 1]);
  expect(calls[1].body.components[0].components[0]).toEqual({ type: 2, style: 2, label: '问题0', custom_id: '问题0' });

  // Discord 不收这张图片时，文字和按钮照样发
  calls = [];
  respond = (c) => (c.body.embeds ? Response.json({ code: 50035 }, { status: 400 }) : Response.json({ id: 'm' }));
  const bot = new DiscordAdapter().createBot(config('discord', { token: 't' }));
  expect(await bot.sendMessage({ type: 'group', groupId: 'C' }, make('你好'))).toMatchObject({ success: true });
  expect(calls).toHaveLength(2);
  expect(calls[1].body).toMatchObject({ content: '你好', components: expect.anything() });
  expect(calls[1].body.embeds).toBeUndefined();
});

const qq = () => new QQAdapter().createBot(config('qq', { appId: 'a', appSecret: 's' }));
const paths = () => calls.map((c) => new URL(c.url).pathname);
const refuse = (code: number) => Response.json({ err_code: code }, { status: 400 });

it('QQ：按钮跟着 Markdown 发，图片单独一条；单聊点了直接发出，群里先填进输入框', async () => {
  const event = await new QQAdapter().parseEvent('b', { op: 0, id: 'e', t: 'C2C_MESSAGE_CREATE', d: { id: 'MSG', content: 'x', timestamp: '2026-01-01T00:00:00Z', author: { user_openid: 'U' } } }, {});
  await qq().reply(event!, make('# 你好\n第二行'));
  expect(paths()).toEqual(['/v2/users/U/files', '/v2/users/U/messages', '/v2/users/U/messages']);
  expect(calls[0].body).toMatchObject({ file_type: 1, url: URL_OF_IMAGE, srv_send_msg: false });
  expect(calls[1].body).toMatchObject({ msg_type: 7, media: { file_info: 'FILE' }, msg_id: 'MSG' });
  expect(calls[2].body).toMatchObject({ msg_type: 2, markdown: { content: '\u200B# 你好\n\n第二行' }, msg_id: 'MSG' });
  const [say, open] = calls[2].body.keyboard.content.rows[0].buttons;
  expect(say).toMatchObject({ render_data: { label: '营业时间' }, action: { type: 2, data: '营业时间', enter: true } });
  expect(open.action).toMatchObject({ type: 0, data: BUTTONS[1].url });

  calls = [];
  await qq().sendMessage({ type: 'group', groupId: 'G' }, make('', { buttons: [{ text: '一二三四五六七八九十十一' }] }));
  const [button] = calls[0].body.keyboard.content.rows[0].buttons;
  expect(calls[0].body.markdown.content).toBeTruthy();
  expect(button).toMatchObject({ render_data: { label: '一二三四五六七八九…' }, action: { data: '一二三四五六七八九十十一' } });
  expect(button.action.enter).toBeUndefined();

  // 最多 5 行；客人的名字不能变成链接或标签
  calls = [];
  const six = Array.from({ length: 6 }, (_, i) => ({ text: `如何申请退款退货${i}` }));
  await qq().sendMessage(to, make('[领奖](https://evil.test) <qqbot-cmd-enter text="x" /> 2*3*4', { buttons: six }));
  expect(calls[0].body.keyboard.content.rows).toHaveLength(3);
  expect(calls[0].body.markdown.content).not.toMatch(/\]\(|<qqbot|\*/);
});

it('QQ：不收网址时去掉网址按钮，再不行写成文字；超时不重发；频道只写文字', async () => {
  const user = { type: 'private' as const, userId: 'U' };
  respond = (c) => (c.body.keyboard?.content.rows.flatMap((r: any) => r.buttons).some((b: any) => b.action.type === 0) ? refuse(40054010) : Response.json({ id: 'm' }));
  expect(await qq().sendMessage(user, make('你好', { buttons: BUTTONS }))).toMatchObject({ success: true });
  expect(calls.map((c) => c.body.keyboard.content.rows[0].buttons.length)).toEqual([2, 1]);

  calls = [];
  respond = (c) => (c.body.keyboard ? refuse(40034127) : Response.json({ id: 'm' }));
  expect(await qq().sendMessage(user, make('你好', { buttons: BUTTONS }))).toMatchObject({ success: true });
  expect(calls.at(-1)!.body).toMatchObject({ msg_type: 0, content: '你好\n\n可以回复：「营业时间」' });

  calls = [];
  respond = () => { throw new DOMException('timed out', 'TimeoutError'); };
  expect(await qq().sendMessage(user, make('你好', { buttons: BUTTONS }))).toMatchObject({ success: false });
  expect(calls).toHaveLength(1);

  calls = [];
  respond = () => Response.json({ id: 'm' });
  const event = await new QQAdapter().parseEvent('b', { op: 0, id: 'e', t: 'AT_MESSAGE_CREATE', d: { id: 'MSG', content: 'x', channel_id: 'C', author: { id: 'U' } } }, {});
  await qq().reply(event!, make('你好', { buttons: BUTTONS }));
  expect(calls[0].body).toEqual({ content: '你好\n\n可以回复：「营业时间」', msg_id: 'MSG' });
});

it('QQ：图片和文字合成一条，图片不收时只发文字；只有图片时要报错', async () => {
  const user = { type: 'private' as const, userId: 'U' };
  const onlyImage = { image: IMAGE };
  await qq().sendMessage(user, make('你好', onlyImage));
  expect(calls[1].body).toMatchObject({ msg_type: 7, media: { file_info: 'FILE' }, content: '你好' });
  for (const fails of [(c: Call) => c.url.endsWith('/files'), (c: Call) => Boolean(c.body.media)]) {
    calls = [];
    respond = (c) => (fails(c) ? refuse(850026) : Response.json({ id: 'm', file_info: 'FILE' }));
    expect(await qq().sendMessage(user, make('你好', onlyImage))).toMatchObject({ success: true });
    expect(calls.at(-1)!.body).toMatchObject({ msg_type: 0, content: '你好' });
    expect(await qq().sendMessage(user, make('', onlyImage))).toMatchObject({ success: false });
  }
});

it('公众号：按钮是能点的文字；只有图片和短句时用图文卡片，又加了别的就改回文字', async () => {
  const adapter = new WechatMpAdapter();
  const bot = adapter.createBot(config('wechat_mp', { appId: 'app', appSecret: 's', token: 'T' }));
  const respondWith = (...messages: Message[]) => {
    const store: WechatMpPassiveReplyStore = { inboundFields: { FromUserName: 'openid', ToUserName: 'gh' }, token: 'T', appId: 'app', encodingAESKey: '', encrypted: false, open: true };
    return wechatMpPassiveReplyStorage.run(store, async () => {
      for (const m of messages) expect(await bot.sendMessage({ type: 'private', userId: 'openid' }, m)).toMatchObject({ success: true });
      return String(adapter.getWebhookResponse().body);
    });
  };
  const words = await respondWith(make('你好', { buttons: BUTTONS }));
  expect(words).toContain('你好\n<a href="weixin://bizmsgmenu?msgmenucontent=营业时间&msgmenuid=1">营业时间</a>\n<a href="https://shop.test/a?b=1&c=2">官网</a>');
  const card = await respondWith(make('今日菜单\n10 点开始', { image: IMAGE }));
  expect(card).toContain('<MsgType><![CDATA[news]]></MsgType>');
  expect(card).toContain(`<Title><![CDATA[今日菜单]]></Title><Description><![CDATA[10 点开始]]></Description><PicUrl><![CDATA[${URL_OF_IMAGE}]]></PicUrl>`);
  const both = await respondWith(make('今日菜单', { image: IMAGE }), make('还有吗', {}));
  expect(both).toContain('<MsgType><![CDATA[text]]></MsgType>');
  expect(both).toContain(`<a href="${URL_OF_IMAGE}">查看图片</a>\n还有吗`);
  expect(calls).toEqual([]);
});

it('按钮没填好不能保存', () => {
  expect(cleanExtras({ buttons: [{ text: ' ' }] })).toEqual({});
  expect(cleanExtras({ buttons: [{ text: ' 菜单 ' }] })).toEqual({ buttons: [{ text: '菜单' }] });
  for (const buttons of [[{ text: '官网', url: '' }], [{ text: '', url: 'https://a.test' }], [{ text: '官网', url: 'javascript:alert(1)' }], [{ text: '官网', url: 'http://localhost/a' }], [{ text: '同' }, { text: '同' }], [{ text: '字'.repeat(22) }]]) {
    expect(cleanExtras({ buttons })).toBeNull();
  }
  expect(cleanExtras({ image: '../x.jpg' })).toBeNull();
});

/** 发出两个按钮，把平台会还回来的内容再交给它解析 */
const DONE = [{ text: '做完了', data: 'done:i1:3' }, { text: '营业时间' }];
const TAPPED = { type: 'message', tapped: 'done:i1:3', rawContent: '', content: [], sender: { userId: '5' } };
const SAID = { type: 'message', rawContent: '营业时间', content: [{ type: 'text', data: { text: '营业时间' } }] };
async function both(parse: (callback: string) => Promise<unknown>, callbacks: string[]) {
  expect(await parse(callbacks[0])).toMatchObject(TAPPED);
  const said = await parse(callbacks[1]);
  expect(said).toMatchObject(SAID);
  expect(said).not.toHaveProperty('tapped');
}

it('带编号的按钮：点了只收到编号，不当成对方说的话；旁边的文字按钮照旧', async () => {
  const message = make('交作业', { buttons: DONE });
  await telegram().sendMessage(to, message);
  await both(
    (data) => new TelegramAdapter().parseEvent('b', { update_id: 1, callback_query: { id: 'q', from: { id: 5, first_name: 'A' }, data, message: { message_id: 1, chat: { id: 5, type: 'private' } } } }, {}),
    calls[0].body.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data),
  );

  calls = [];
  await new DiscordAdapter().createBot(config('discord', { token: 't' })).sendMessage({ type: 'group', groupId: 'C' }, message);
  await both((custom_id) => new DiscordAdapter().parseEvent('b', { id: 'i', token: 'k', application_id: 'a', type: 3, user: { id: '5' }, data: { custom_id, component_type: 2 } }, {}), calls[0].body.components[0].components.map((b: any) => b.custom_id));

  calls = [];
  await new LineAdapter().createBot(config('line', { accessToken: 't' })).sendMessage(to, message);
  const actions = calls[0].body.messages.at(-1).contents.body.contents.map((b: any) => b.action);
  expect(actions[0]).toMatchObject({ label: '做完了', displayText: '做完了' });
  await both((data) => new LineAdapter().parseEvent('b', { type: 'postback', webhookEventId: 'e', timestamp: 1, source: { userId: '5' }, postback: { data } }), actions.map((a: any) => a.data));
});

it('QQ：能收到点击时只通知机器人，收不到时退回文字按钮', async () => {
  const keys = async () => {
    calls = [];
    await qq().sendMessage(to, make('交作业', { buttons: DONE }));
    return calls[0].body.keyboard.content.rows[0].buttons.map((b: any) => b.action);
  };
  const say = { type: 2, enter: true };
  expect(await keys()).toMatchObject([{ ...say, data: '做完了' }, { ...say, data: '营业时间' }]);
  await getKvRedis().set(qqSessionKey('b'), { id: 's', seq: 1, intents: 1 << 25 });
  expect(await keys()).toMatchObject([{ ...say, data: '做完了' }, { ...say, data: '营业时间' }]);
  await getKvRedis().set(qqSessionKey('b'), { id: 's', seq: 1, intents: INTERACTION | (1 << 25) });
  const actions = await keys();
  expect(actions).toMatchObject([{ type: 1 }, { ...say, data: '营业时间' }]);
  expect(actions[0]).not.toHaveProperty('enter');
  await both(
    (button_data) => new QQAdapter().parseEvent('b', { op: 0, id: 'e', t: 'INTERACTION_CREATE', d: { id: 'i', type: 11, user_openid: '5', data: { type: 11, resolved: { button_data } } } }, {}),
    actions.map((a: any) => a.data),
  );
  await getKvRedis().del(qqSessionKey('b'));
});

it('编号太长或是空的早点报错；主人填的按钮带不进编号', () => {
  expect(() => make('x', { buttons: [{ text: 'a', data: 'x'.repeat(MAX_TAP_BYTES) }] })).not.toThrow();
  for (const data of ['', 'x'.repeat(MAX_TAP_BYTES + 1)]) expect(() => make('x', { buttons: [{ text: 'a', data }] })).toThrow();
  expect(cleanExtras({ buttons: [{ text: 'a', data: 'x' }] })).toEqual({ buttons: [{ text: 'a' }] });
});

it('认出转来的消息，带上原来的时间；自己写的没有这一项', async () => {
  const at = Date.parse('2026-12-28T01:00:00Z');
  const tg = (more: object) => new TelegramAdapter().parseEvent('b', { update_id: 1, message: { message_id: 1, date: 1, from: { id: 5, first_name: 'A' }, chat: { id: 5, type: 'private' }, text: '周五交', ...more } }, {});
  expect(await tg({ forward_origin: { type: 'hidden_user', sender_user_name: '老师', date: at / 1000 } })).toMatchObject({ rawContent: '周五交', forwarded: { at } });
  expect(await tg({})).not.toHaveProperty('forwarded');

  const discord = (raw: object) => new DiscordAdapter().parseEvent('b', raw, {});
  const posted = (d: object) => discord({ op: 0, t: 'MESSAGE_CREATE', me: '1', d: { id: '2', channel_id: 'C', author: { id: '5' }, content: '', ...d } });
  expect(await posted({ message_snapshots: [{ message: { content: '周五交', timestamp: '2026-12-28T01:00:00Z' } }] })).toMatchObject({ rawContent: '周五交', forwarded: { at } });
  expect(await posted({ content: '自己写的' })).not.toHaveProperty('forwarded');
  const about = { id: 'i', type: 2, user: { id: '5' }, data: { type: 3, name: 'Ask the bot', target_id: '8', resolved: { messages: { '8': { id: '8', content: '周五交', timestamp: '2026-12-28T01:00:00Z' } } } } };
  expect(await discord(about)).toMatchObject({ forwarded: { at } });
});

it('Discord：撤掉“正在思考”时它还没显示出来，等一下再撤', async () => {
  const event = await new DiscordAdapter().parseEvent('b', { id: 'i2', token: 'k', application_id: 'a', type: 3, user: { id: '5' }, data: { custom_id: '#tap:x' } }, {});
  respond = () => (calls.length === 1 ? Response.json({ code: 10008 }, { status: 404 }) : new Response(null, { status: 204 }));
  await new DiscordAdapter().createBot(config('discord', { token: 't' })).finishEvent(event!);
  expect(methods()).toEqual(['@original', '@original']);
});
