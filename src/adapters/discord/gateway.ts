import { createHmac } from 'node:crypto';
import { secretEquals } from '@/lib/webhook/verify-secret';
import type { Message, MessageEvent, NoticeEvent } from '@/types';
import { senderOf, timeOf, withFiles, type Attachment, type User } from './interaction';

/**
 * 长连接（src/lib/bots/discord-socket.ts）收到的事件。主人打开后才有：频道里的普通消息、私信、别人进出服务器。
 * https://docs.discord.com/developers/events/gateway
 */

type GatewayUser = User & { bot?: boolean };
type Content = { content?: string; attachments?: Attachment[]; sticker_items?: { name: string }[] };
type Posted = Content & {
  id: string;
  type?: number;
  channel_id: string;
  guild_id?: string;
  timestamp?: string;
  edited_timestamp?: string | null;
  webhook_id?: string;
  author?: GatewayUser;
  /** 发消息的人在这个服务器里的昵称和身份组 */
  member?: { nick?: string | null; roles?: string[] };
  mentions?: GatewayUser[];
  mention_roles?: string[];
  referenced_message?: Posted | null;
  /** 转发来的消息 */
  message_snapshots?: { message?: Content & { timestamp?: string } }[];
};
type Member = { guild_id: string; user?: GatewayUser; nick?: string | null; joined_at?: string };

/** me：机器人自己的编号 */
export type GatewayEvent = { op: 0; s?: number | null; me: string } & ({ t: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE'; d: Posted } | { t: 'GUILD_MEMBER_ADD' | 'GUILD_MEMBER_REMOVE'; d: Member });

export const isGatewayEvent = (raw: unknown): raw is GatewayEvent => {
  const x = raw as { op?: unknown; t?: unknown; d?: unknown } | null;
  return x?.op === 0 && typeof x.t === 'string' && Boolean(x.d);
};
export const isGatewayMessage = (raw: unknown): raw is Extract<GatewayEvent, { d: Posted }> => isGatewayEvent(raw) && (raw.t === 'MESSAGE_CREATE' || raw.t === 'MESSAGE_UPDATE');

/** 普通消息和回复；别的是“某某加入了”“置顶了消息”这类提示 */
const SAID = [0, 19];

/** 值得处理的才交给流程：不理会机器人和 Webhook 发的，也不理会没有权限看内容的 */
export function isWorthHandling({ t, d }: { t?: string | null; d?: any }): boolean {
  if (t === 'GUILD_MEMBER_ADD' || t === 'GUILD_MEMBER_REMOVE') return Boolean(d?.user && !d.user.bot);
  // 没写修改时间的只是链接的预览加载好了；私聊里没有违规可查
  if (t === 'MESSAGE_UPDATE' && !(d?.edited_timestamp && d.guild_id)) return false;
  if ((t !== 'MESSAGE_CREATE' && t !== 'MESSAGE_UPDATE') || !d?.author || d.author.bot || d.webhook_id || !SAID.includes(d.type ?? 0)) return false;
  return Boolean(d.content || d.attachments?.length || d.sticker_items?.length || d.message_snapshots?.length);
}

// ==================== 交给本机接收地址时的签名 ====================

export const GATEWAY_SIGNATURE = 'x-gateway-signature';
export const GATEWAY_TIMESTAMP = 'x-gateway-timestamp';
const FRESH_SEC = 5 * 60;

/** Discord 的签名只有它自己做得出来，长连接收到的改用 Token 签 */
export const signGateway = (token: string, timestamp: string, body: string) => createHmac('sha256', token).update(`discord-gateway:${timestamp}:${body}`).digest('hex');

export function verifyGateway(token: string, headers: Record<string, string>, body: string): boolean {
  const timestamp = headers[GATEWAY_TIMESTAMP] ?? '';
  if (!token || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > FRESH_SEC) return false;
  return secretEquals(headers[GATEWAY_SIGNATURE], signGateway(token, timestamp, body));
}

// ==================== 变成统一的事件 ====================

/** 去掉 @ 机器人自己，别人的编号换成名字 */
function readable({ content = '', mentions = [] }: Pick<Posted, 'content' | 'mentions'>, me: string): string {
  const names = new Map(mentions.map((u) => [u.id, u.global_name || u.username || u.id]));
  return content
    .replace(/<@!?(\d+)>/g, (all, id: string) => (id === me ? '' : names.has(id) ? `@${names.get(id)}` : all))
    .replace(/<a?(:\w+:)\d+>/g, '$1')
    .trim();
}

function parseMessage(botId: string, d: Posted, raw: GatewayEvent): MessageEvent {
  const { me } = raw;
  const forwarded = (d.message_snapshots ?? []).flatMap((x) => (x.message ? [x.message] : []));
  const parts = [d, ...forwarded];
  const text = [readable(d, me), ...forwarded.map((x) => readable(x, me)), ...parts.flatMap((x) => (x.sticker_items ?? []).map((s) => `[表情:${s.name}]`))].filter(Boolean).join('\n');
  const { content, rawContent } = withFiles(text, parts.flatMap((x) => x.attachments ?? []));

  const before = d.referenced_message;
  const quoted: Message = [];
  if (before) {
    const said = readable(before, me);
    quoted.push({ type: 'reply', data: { messageId: before.id, ...(said ? { text: said } : {}) } });
    const pictures = withFiles('', before.attachments ?? []).content.filter((x) => x.type === 'image');
    quoted.push(...pictures.map((x) => ({ ...x, data: { ...x.data, quoted: true } })));
  }
  const isGroup = Boolean(d.guild_id);
  const sender = senderOf(d.author);
  const edited = raw.t === 'MESSAGE_UPDATE';
  return {
    // 同一条消息每改一次算一件新的事
    id: edited ? `${d.id}:${d.edited_timestamp}` : d.id,
    type: 'message',
    subType: isGroup ? 'group' : 'private',
    platform: 'discord',
    botId,
    timestamp: Date.parse(d.timestamp ?? '') || Date.now(),
    sender: { ...sender, fullName: d.member?.nick || sender.fullName },
    content: [...quoted, ...content],
    rawContent,
    // 发消息用的是频道编号，不是服务器编号
    groupId: isGroup ? d.channel_id : undefined,
    guildId: d.guild_id,
    targetId: d.mentions?.find((u) => u.id !== me && !u.bot)?.id,
    messageId: d.id,
    ...(edited ? { edited } : {}),
    ...(forwarded.length ? { forwarded: { at: timeOf(forwarded[0].timestamp) } } : {}),
    raw,
  };
}

/** 说话的频道（groupId）由 DiscordBot.completeEvent 补上 */
function parseMember(botId: string, d: Member, raw: GatewayEvent): NoticeEvent {
  const joined = raw.t === 'GUILD_MEMBER_ADD';
  const sender = senderOf(d.user);
  return {
    id: [raw.t, d.guild_id, sender.userId, joined ? d.joined_at : raw.s].join(':'),
    type: 'notice',
    subType: joined ? 'group_member_increase' : 'group_member_decrease',
    happening: joined ? 'join' : 'leave',
    platform: 'discord',
    botId,
    timestamp: Date.now(),
    sender,
    guildId: d.guild_id,
    targetId: sender.userId,
    raw,
  };
}

export function parseGatewayEvent(botId: string, raw: GatewayEvent): MessageEvent | NoticeEvent | null {
  if (!isWorthHandling(raw)) return null;
  return isGatewayMessage(raw) ? parseMessage(botId, raw.d, raw) : parseMember(botId, raw.d as Member, raw);
}
