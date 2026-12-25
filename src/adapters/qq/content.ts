import type { ReplySegment } from '@/types';

/** 把 QQ 发来的表情、卡片、引用消息变成能看懂的文字 */

type Ark = { prompt?: string; ark_name?: string; fields?: Record<string, unknown> };
export type QQInbound = {
  content?: unknown;
  attachments?: unknown;
  mentions?: { member_openid?: string; id?: string; username?: string; member_nickname?: string; is_you?: boolean }[];
  ark_data?: Ark;
  msg_elements?: (QQInbound & { msg_idx?: string })[];
};

/** QQ 表情在文字里是一段标签，ext 是 base64 的 {"text":"[微笑]"} */
const FACE = /<faceType=\d+,faceId="[^"]*",ext="([^"]*)">/g;

function faceName(ext: string): string {
  try {
    const { text } = JSON.parse(Buffer.from(ext, 'base64').toString('utf8')) as { text?: unknown };
    return typeof text === 'string' && text ? text : '[表情]';
  } catch {
    return '[表情]';
  }
}

/** 表情换成名字，@ 别人的编号换成昵称，@ 机器人自己的去掉 */
export function plainText({ content, mentions }: QQInbound): string {
  if (typeof content !== 'string') return '';
  let text = content.replace(FACE, (_, ext: string) => faceName(ext));
  for (const m of Array.isArray(mentions) ? mentions : []) {
    if (!m) continue;
    const name = m.member_nickname || m.username;
    for (const id of [m.member_openid, m.id]) {
      if (id) text = text.replaceAll(`<@${id}>`, m.is_you ? '' : name ? `@${name}` : '@');
    }
  }
  return text.replaceAll('<@all>', '@全体成员').trim();
}

const CARD_FIELDS = ['title', 'desc', 'address', 'nickname', 'jump_url'];

/** 小程序、位置、名片、分享的文章：写出名称和主要内容 */
export function cardText(ark: Ark | undefined): string {
  if (!ark || typeof ark !== 'object') return '';
  const fields = ark.fields ?? {};
  const words = CARD_FIELDS.map((k) => fields[k]).filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  if (!words.length && ark.prompt) words.push(ark.prompt);
  return words.length || ark.ark_name ? `[${ark.ark_name || '卡片'}] ${[...new Set(words)].join(' ')}`.trim() : '';
}

/** 引用的那条消息 */
export function quoteOf({ msg_elements }: QQInbound): { text: string; attachments: unknown; segment: ReplySegment } | null {
  const quoted = Array.isArray(msg_elements) ? msg_elements[0] : undefined;
  if (!quoted) return null;
  const text = [plainText(quoted), cardText(quoted.ark_data)].filter(Boolean).join('\n');
  return { text, attachments: quoted.attachments, segment: { type: 'reply', data: { messageId: quoted.msg_idx ?? '', text } } };
}
