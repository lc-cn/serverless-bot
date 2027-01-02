import { clicked } from '@/lib/bots/reply-extras';
import { generateId } from '@/lib/shared/utils';
import type { Message, MessageEvent, NoticeEvent } from '@/types';

/** 把 Discord 推送来的交互（命令、右键菜单、按钮、表单）和“被安装”通知变成统一的事件 */

/** 机器人回复下面的“继续说”按钮、点开的表单，以及表单里的两项 */
export const SAY = 'bot:say';
const SAY_TEXT = 'text';
const SAY_FILES = 'files';

/** 接入时自动建好的命令：说的话原样交给机器人，不带命令名 */
export const ASK_COMMAND = 'ask';
export const ASK_ABOUT_COMMAND = 'Ask the bot';
/** 命令里的这几项另有用处，不算对方说的话 */
/** 不叫 text：以前建的命令用的是 text，流程按“/命令 text=内容”认它们，要保持不变 */
export const TEXT_OPTION = 'message';
export const PRIVATE_OPTION = 'private';

/** 只有对方看得到 */
export const EPHEMERAL = 64;
const IMAGE = /^image\/(png|jpe?g|webp|gif)/i;

export type User = { id: string; username?: string; global_name?: string | null; avatar?: string | null };
export type Attachment = { id: string; url: string; filename?: string; content_type?: string };
type Option = { type?: number; name?: string; value?: unknown; options?: Option[] };
type Field = { type?: number; custom_id?: string; value?: unknown; values?: string[]; component?: Field; components?: Field[] };
type DiscordMessage = { id: string; content?: string; timestamp?: string; attachments?: Attachment[]; flags?: number };

export type Interaction = {
  id?: string;
  type: number;
  token?: string;
  application_id?: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { name?: string };
  /** 在哪里用的：0 服务器，1 和机器人的私聊，2 别人之间的私聊或多人私聊 */
  context?: number;
  /** 对方的界面语言 */
  locale?: string;
  /** permissions：这个人在这个频道里的权限，是一个很大的整数 */
  member?: { user: User; permissions?: string };
  user?: User;
  message?: DiscordMessage;
  data?: {
    type?: number;
    name?: string;
    custom_id?: string;
    target_id?: string;
    options?: Option[];
    values?: string[];
    components?: Field[];
    resolved?: { attachments?: Record<string, Attachment>; messages?: Record<string, DiscordMessage> };
  };
};

/** Webhook Events：和交互发到同一个地址，格式不同 */
export type AppEvent = {
  type: 0 | 1;
  application_id: string;
  event?: {
    type: string;
    timestamp: string;
    data?: { integration_type?: number; user?: User; guild?: { id: string; name?: string; system_channel_id?: string | null } };
  };
};

export const isAppEvent = (raw: unknown): raw is AppEvent => {
  const x = raw as { type?: number; token?: string; event?: unknown } | null;
  return Boolean(x && !x.token && (x.type === 0 || x.event));
};

export const timeOf = (iso?: string) => Date.parse(iso ?? '') || undefined;

const isSay = (it: Interaction) => it.data?.custom_id === SAY;
/** 点了“继续说”：直接弹出表单，不运行流程 */
export const opensForm = (it: Interaction) => it.type === 3 && isSay(it);

const flatOptions = (options: Option[] = []): Option[] =>
  options.flatMap((o) => (o.type === 1 || o.type === 2 ? [{ type: o.type, name: o.name }, ...flatOptions(o.options)] : [o]));

/** 只有提问的人看得到的对话：提问时选了“只有我能看到”，或者接着这样的回复往下说 */
export const isHidden = (it: Interaction): boolean =>
  Boolean((it.message?.flags ?? 0) & EPHEMERAL) || flatOptions(it.data?.options).some((o) => o.name === PRIVATE_OPTION && o.value === true);

/** 对方在和机器人一来一回地说话，回复下面要留一个继续说的入口 */
export const isConversation = (it: Interaction): boolean =>
  (!it.guild_id && it.context !== 2) || isHidden(it) || isSay(it) || [ASK_COMMAND, ASK_ABOUT_COMMAND].includes(it.data?.name ?? '');

export const isChinese = (locale: string | undefined, text = '') => (locale ? locale.startsWith('zh') : /\p{Script=Han}/u.test(text));

export function sayButton(zh: boolean, label = zh ? '继续说' : 'Reply') {
  return { type: 2, style: 2, label, custom_id: SAY };
}

export function sayForm(zh: boolean) {
  return {
    custom_id: SAY,
    title: zh ? '继续说' : 'Reply',
    components: [
      { type: 18, label: zh ? '想说什么' : 'Your message', component: { type: 4, custom_id: SAY_TEXT, style: 2, max_length: 4000, required: true } },
      { type: 18, label: zh ? '图片或文件（可不选）' : 'Pictures or files (optional)', component: { type: 19, custom_id: SAY_FILES, min_values: 0, max_values: 3, required: false } },
    ],
  };
}

/** 表单里填的每一项。旧格式外面是一行（type 1），新格式外面是标签（type 18） */
function formFields(components: Field[] = []): Field[] {
  return components.flatMap((c) => (c.custom_id ? [c] : formFields([...(c.component ? [c.component] : []), ...(c.components ?? [])])));
}

/** 图片和文件；没有写字时用占位的字说明发了什么 */
export function withFiles(text: string, files: Attachment[]): { content: Message; rawContent: string } {
  const images = files.filter((f) => IMAGE.test(f.content_type ?? ''));
  const kindOf = (f: Attachment) => (/^(audio|video)\//.exec(f.content_type ?? '')?.[1] ?? 'file') as 'audio' | 'video' | 'file';
  const others = files.filter((f) => !images.includes(f));
  const content: Message = [
    ...(text ? [{ type: 'text' as const, data: { text } }] : []),
    ...images.map((f) => ({ type: 'image' as const, data: { url: f.url } })),
    ...others.map((f) => ({ type: kindOf(f), data: { url: f.url, file_name: f.filename, mime_type: f.content_type } })),
  ];
  const placeholders = [...images.map(() => '[图片]'), ...others.map((f) => ({ audio: '[语音]', video: '[视频]', file: `[文件:${f.filename || f.id}]` })[kindOf(f)])];
  return { content, rawContent: text || placeholders.join('\n') };
}

type Said = { text: string; files?: Attachment[]; targetId?: string; quoted?: string };

function commandSaid(it: Interaction): Said {
  const { name = '', type, target_id, resolved } = it.data ?? {};
  // 右键一条消息：把那条消息交给机器人
  if (type === 3) {
    const message = resolved?.messages?.[target_id ?? ''];
    const text = message?.content ?? '';
    return { text: name === ASK_ABOUT_COMMAND ? text : `/${name} ${text}`.trim(), files: message?.attachments };
  }
  // 右键一个人
  if (type === 2) return { text: `/${name} <@${target_id}>`, targetId: target_id };
  const options = flatOptions(it.data?.options).filter((o) => o.name !== PRIVATE_OPTION);
  const files = options.flatMap((o) => (o.type === 11 ? (resolved?.attachments?.[String(o.value)] ?? []) : []));
  const written = options.filter((o) => o.type !== 11);
  const isText = (o: Option) => o.name === TEXT_OPTION && o.type === 3;
  const words = written.map((o) => (o.type === 1 || o.type === 2 || isText(o) ? String(isText(o) ? (o.value ?? '') : o.name) : `${o.name}=${o.value ?? ''}`));
  if (name === ASK_COMMAND && options.length > 0 && written.every(isText)) return { text: words.join(' ').trim(), files };
  return { text: `/${name} ${words.join(' ')}`.trim(), files, targetId: options.find((o) => o.type === 6)?.value as string | undefined };
}

function formSaid(it: Interaction): Said {
  const fields = formFields(it.data?.components);
  const files = fields.flatMap((f) => (f.type === 19 ? (f.values ?? []).flatMap((id) => it.data?.resolved?.attachments?.[id] ?? []) : []));
  // 在哪条消息下面点的“继续说”，就算引用了哪条
  if (isSay(it)) return { text: String(fields.find((f) => f.custom_id === SAY_TEXT)?.value ?? '').trim(), files, quoted: it.message?.id };
  const written = fields.filter((f) => f.type !== 19).map((f) => `${f.custom_id}=${f.values ? f.values.join(',') : (f.value ?? '')}`);
  return { text: [`modal:${it.data?.custom_id || 'modal'}`, written.join('&')].filter(Boolean).join('|'), files };
}

function saidIn(it: Interaction): Said | null {
  switch (it.type) {
    case 2:
      return [1, 2, 3].includes(it.data?.type ?? 1) ? commandSaid(it) : null;
    case 3:
      // 文字按钮的编号就是按钮上的字；下拉菜单说的是选中的项
      return opensForm(it) ? null : { text: it.data?.values?.join(' ') || it.data?.custom_id || '' };
    case 5:
      return formSaid(it);
    default:
      return null;
  }
}

/** 管理员，或能管理服务器的人 */
export function isManager(permissions?: string): boolean {
  if (!permissions || !/^\d+$/.test(permissions)) return false;
  return (BigInt(permissions) & BigInt((1 << 3) | (1 << 5))) !== BigInt(0);
}

export const senderOf = (user?: User, permissions?: string): MessageEvent['sender'] => ({
  userId: user?.id || '',
  nickname: user?.username || '',
  fullName: user?.global_name || undefined,
  avatar: user?.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : undefined,
  role: isManager(permissions) ? 'admin' : 'normal',
});

export function parseInteraction(botId: string, it: Interaction): MessageEvent | null {
  const said = saidIn(it);
  if (!said) return null;
  const { content, rawContent, tapped } = it.type === 3 && !it.data?.values ? clicked(said.text) : { ...withFiles(said.text, said.files ?? []), tapped: undefined };
  // 只有提问的人看得到的，当成和他私聊：不和频道里别人的话记在一起
  // 装进自己账号的机器人能在别人的私聊里用，那里不止他一个人看得到，不能带出他和机器人私聊的内容
  const isGroup = (Boolean(it.guild_id) || it.context === 2) && !isHidden(it);
  // 右键让机器人看的是别人写的话，不能借点的人的管理员身份执行
  const isQuoted = it.data?.type === 3 && it.data.name === ASK_ABOUT_COMMAND;
  const about = it.type === 2 && it.data?.type === 3 ? it.data.resolved?.messages?.[it.data.target_id ?? ''] : undefined;
  const id = it.id ? String(it.id) : generateId();
  return {
    id,
    type: 'message',
    subType: isGroup ? 'group' : 'private',
    platform: 'discord',
    botId,
    timestamp: Date.now(),
    sender: senderOf(it.member?.user ?? it.user, isQuoted ? undefined : it.member?.permissions),
    content: said.quoted ? [{ type: 'reply', data: { messageId: said.quoted } }, ...content] : content,
    rawContent,
    // 发消息用的是频道编号，不是服务器编号
    groupId: isGroup ? it.channel_id : undefined,
    groupName: (isGroup && it.channel?.name) || undefined,
    guildId: it.guild_id,
    targetId: said.targetId,
    messageId: id,
    ...(it.type === 5 ? { inForm: true } : {}),
    ...(tapped === undefined ? {} : { tapped }),
    // 右键一条消息交给机器人，里面是别人写的话
    ...(about ? { forwarded: { at: timeOf(about.timestamp) } } : {}),
    raw: it,
  };
}

/** 有人把机器人装进自己的账号或服务器，或者取消了授权 */
export function parseAppEvent(botId: string, { event }: AppEvent): NoticeEvent | null {
  const user = event?.data?.user;
  if (!event || !user) return null;
  const base = {
    // 平台没给编号；重发的是同样的内容
    id: `${event.type}:${user.id}:${event.timestamp}`,
    type: 'notice' as const,
    platform: 'discord',
    botId,
    timestamp: Date.parse(event.timestamp) || Date.now(),
    sender: senderOf(user),
    raw: event,
  };
  if (event.type === 'APPLICATION_DEAUTHORIZED') return { ...base, subType: 'custom', happening: 'unfollow' };
  if (event.type !== 'APPLICATION_AUTHORIZED') return null;
  const guild = event.data?.guild;
  if (event.data?.integration_type === 1 || !guild) return { ...base, subType: 'friend_add', happening: 'follow' };
  // 服务器没有设“系统消息频道”时，不知道往哪里说话，流程不处理
  const channel = guild.system_channel_id;
  return { ...base, subType: 'custom', ownStatus: 'added', guildId: guild.id, guildName: guild.name, ...(channel ? { happening: 'added', groupId: channel } : {}), groupName: guild.name, operatorId: user.id };
}
