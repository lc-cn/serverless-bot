import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withExtras, cleanExtras } from '@/lib/bots/reply-extras';
import { wechatMpPassiveReplyStorage, type WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import type { BotConfig, Message } from '@/types';
import { DiscordAdapter } from './discord';
import { QQAdapter } from './qq';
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
