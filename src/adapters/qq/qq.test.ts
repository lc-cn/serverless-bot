import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotConfig, MessageEvent } from '@/types';
import { isMenuReady, menuRulesFor, type MenuItem } from '@/lib/bots/chat-menu';
import { QQAdapter } from './adapter';
import { QQBot } from './bot';
import { menuFromQQ, menuToQQ, panelOf } from './menu';

/** QQ 发来的各种内容，和机器人在群里能做的事 */

type Call = { method: string; path: string; body: any };
let calls: Call[];
let respond: (call: Call) => Response;
const config = { id: 'qq-x', platform: 'qq', name: 'q', enabled: true, config: { appId: 'a', appSecret: 's' }, createdAt: 0, updatedAt: 0 } as BotConfig;

beforeEach(() => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubEnv('KV_BACKEND', 'memory');
  calls = [];
  respond = () => Response.json({ id: 'sent', file_info: 'FILE' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.includes('getAppAccessToken')) return Response.json({ access_token: 't', expires_in: 7200 });
    const call = { method: init.method!, path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return respond(call);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const parse = async (t: string, d: object) => (await new QQAdapter().parseEvent('qq-x', { op: 0, id: `EVENT_${t}`, t, d }, {})) as MessageEvent;
const bot = () => new QQAdapter().createBot(config);
const at = () => new Date().toISOString();
const fromUser = (d: object) => parse('C2C_MESSAGE_CREATE', { id: 'M', timestamp: at(), author: { user_openid: 'U' }, ...d });
const inGroup = (d: object) => parse('GROUP_MESSAGE_CREATE', { id: 'M', timestamp: at(), group_openid: 'G', author: { member_openid: 'P' }, ...d });
const text = (words: string) => [{ type: 'text' as const, data: { text: words } }];

it('表情、卡片和 @ 都写成看得懂的字', async () => {
  const ext = Buffer.from(JSON.stringify({ text: '[微笑]' })).toString('base64');
  expect((await fromUser({ content: `你好<faceType=1,faceId="14",ext="${ext}">` })).rawContent).toBe('你好[微笑]');
  expect((await fromUser({ content: '<faceType=1,faceId="14",ext="坏的">' })).rawContent).toBe('[表情]');
  const map = { ark_name: '位置', prompt: '[位置]', fields: { title: '南门店', address: '人民路 1 号' } };
  expect((await fromUser({ content: '', message_type: 3, ark_data: map })).rawContent).toBe('[位置] 南门店 人民路 1 号');
  const mentions = [{ member_openid: 'ME', is_you: true }, { member_openid: 'X', member_nickname: '小红' }];
  expect((await inGroup({ content: '<@ME> 问问<@X>', mentions })).rawContent).toBe('问问@小红');
});

it('引用一条消息：自己写了字的不混在一起，什么都没写时问的就是那一条', async () => {
  const msg_elements = [{ msg_idx: 'REF', content: '蓝色款 99 元', attachments: [{ content_type: 'image/png', url: 'https://a.test/1.png' }] }];
  const asked = await fromUser({ content: '还有货吗', message_type: 103, msg_elements });
  expect(asked.rawContent).toBe('还有货吗');
  expect(asked.content).toEqual([
    { type: 'text', data: { text: '还有货吗' } },
    { type: 'image', data: { url: 'https://a.test/1.png', quoted: true } },
    { type: 'reply', data: { messageId: 'REF', text: '蓝色款 99 元' } },
  ]);
  const bare = await parse('GROUP_AT_MESSAGE_CREATE', { id: 'M', content: ' ', group_openid: 'G', author: { member_openid: 'P' }, msg_elements });
  expect(bare.rawContent).toBe('蓝色款 99 元\n[图片]');
});

it('别的机器人在群里说话时不理', async () => {
  expect(await inGroup({ content: '营业时间', author: { member_openid: 'B', bot: true } })).toBeNull();
});

it('点按钮等于说了那句话，马上应答，用事件编号回复', async () => {
  const click = { id: 'I', type: 11, timestamp: at(), group_openid: 'G', group_member_openid: 'P', data: { type: 11, resolved: { button_data: '营业时间' } } };
  const event = await parse('INTERACTION_CREATE', click);
  expect(event).toMatchObject({ type: 'message', subType: 'group', groupId: 'G', sender: { userId: 'P' }, rawContent: '营业时间' });
  const q = bot();
  expect(await q.isAddressed(event)).toBe(true);
  await q.noteIncoming(event);
  expect(calls).toEqual([{ method: 'PUT', path: '/interactions/I', body: { code: 0 } }]);
  await q.reply(event, text('九点'));
  expect(calls[1]).toMatchObject({ path: '/v2/groups/G/messages', body: { event_id: 'EVENT_INTERACTION_CREATE', content: '九点' } });
  expect(calls[1].body.msg_id).toBeUndefined();
  // 评价、授权不是在说话
  expect(await parse('INTERACTION_CREATE', { id: 'I', type: 18, user_openid: 'U', data: { type: 18, resolved: { authorize_data: {} } } })).toBeNull();
});

it('回复次数用完或消息过期时改成主动消息，其他错误照常报', async () => {
  const event = await fromUser({ content: '在吗' });
  respond = (c) => (c.body.msg_id ? Response.json({ message: '超过次数', err_code: 40034128 }, { status: 400 }) : Response.json({ id: 'sent' }));
  expect(await bot().reply(event, text('在'))).toMatchObject({ success: true });
  expect(calls.map((c) => c.body.msg_id)).toEqual(['M', undefined]);
  calls = [];
  respond = () => Response.json({ err_code: 40054013 }, { status: 400 });
  expect(await bot().reply(event, text('在'))).toMatchObject({ success: false });
  expect(calls).toHaveLength(1);
});

it('客人带来的 @所有人 不生效，正在输入只在单聊显示', async () => {
  await bot().sendMessage({ type: 'group', groupId: 'G' }, text('你好 <qqbot-at-everyone />'));
  expect(calls[0].body.content).not.toContain('<qqbot-at-everyone');
  calls = [];
  bot().startTyping(await fromUser({ content: '在吗' }));
  bot().startTyping(await inGroup({ content: '在吗' }));
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ path: '/v2/users/U/messages', body: { msg_type: 6, input_notify: { input_type: 1 }, msg_id: 'M' } });
});

it('转发时文件和视频都带上，单独发', async () => {
  const file = { type: 'file' as const, data: { url: 'https://a.test/x', file_name: '报价.pdf' } };
  expect(await bot().sendMessage({ type: 'private', userId: 'O' }, [...text('看这个'), file, { type: 'video', data: { url: 'https://a.test/v' } }])).toMatchObject({ success: true });
  expect(calls.map((c) => c.body.file_type ?? c.body.content ?? c.body.msg_type)).toEqual([4, 7, 2, 7, '看这个']);
  expect(calls[0].body.file_name).toBe('报价.pdf');
  calls = [];
  respond = (c) => (c.path.endsWith('/files') ? Response.json({}, { status: 400 }) : Response.json({ id: 'sent' }));
  await bot().sendMessage({ type: 'private', userId: 'O' }, [...text('看这个'), file]);
  expect(calls.slice(1).map((c) => c.body.content)).toEqual(['（有 1 个文件没能发过来）', '看这个']);
});

it('禁言、解除和移出群；办不到时返回 false', async () => {
  const q = bot();
  expect(await q.muteMember('G', 'P', 600)).toBe(true);
  const [{ op, mute_expire_at }] = calls[0].body.members;
  expect(op).toBe('add');
  expect(await q.muteMember('G', 'P', Number.NaN)).toBe(false);
  expect(Date.parse(mute_expire_at) - Date.now()).toBeGreaterThan(590_000);
  await q.muteMember('G', 'P', 0);
  expect(calls[1]).toMatchObject({ path: '/v2/groups/G/restrict_chat_setting', body: { members: [{ op: 'del', member_openid: 'P', mute_expire_at: '' }] } });
  respond = () => Response.json({ err_code: 40103012 }, { status: 400 });
  expect(await q.removeMember('G', 'P')).toBe(false);
  expect(calls[2]).toMatchObject({ path: '/v2/groups/G/batch_remove_members', body: { member_openids: ['P'] } });
});

describe('聊天菜单', () => {
  const items: MenuItem[] = [
    { name: '营业时间', do: 'say', text: '几点开门' },
    { name: '售后', do: 'group', items: [{ name: '退换货', do: 'say', text: '买了七天以内的东西想退要怎么办' }, { name: '官网', do: 'open', url: 'https://shop.test' }] },
    { name: '联网', do: 'keep', raw: { name: '联网', type: 'switch', switch: { switch_id: '1', default: false } } },
  ];

  it('发出去再读回来不变，平台上原有的开关留着', () => {
    expect(menuFromQQ(menuToQQ(items))).toEqual(items);
    expect(isMenuReady(items, menuRulesFor('qq')!)).toBe(true);
  });

  it('群里的指令：话短就用话本身，太长用菜单上的名字', () => {
    expect(panelOf(items).items).toEqual([
      { type: 'command', name: '几点开门', desc: '营业时间' },
      { type: 'command', name: '退换货', desc: '买了七天以内的东西想退要怎么办' },
      { type: 'link', name: '官网', link: 'https://shop.test' },
    ]);
  });

  it('发布时更新自己建的指令面板，清空时删掉，不动别的', async () => {
    let remark = 'chat-menu';
    respond = ({ method, path }) => Response.json(method === 'GET' && path === '/v2/panels' ? { records: [{ panel_id: 'P', panel: { remark } }] } : {});
    const bot = new QQBot(config);
    const did = async (menu: MenuItem[]) => {
      calls = [];
      await bot.saveMenu(menu);
      return calls.map(({ method, path }) => `${method} ${path}`);
    };
    const list = 'GET /v2/panels';
    expect(await did(items)).toEqual(['PUT /v2/menu', list, 'PUT /v2/panels/P']);
    expect(await did([])).toEqual(['PUT /v2/menu', list, 'DELETE /v2/panels/P']);
    remark = '主人自己的';
    expect(await did(items)).toEqual(['PUT /v2/menu', list, 'POST /v2/panels']);
    expect(await did([])).toEqual(['PUT /v2/menu', list]);
  });
});
