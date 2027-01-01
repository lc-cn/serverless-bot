import { isGatewayMessage } from '@/adapters/discord/gateway';
import { cardText, plainText, type QQInbound } from '@/adapters/qq/content';
import type { MessageEvent } from '@/types';

/** 一个人在这条消息里自己说的。引用的话、@ 到的人的名字是别人写的，不算他的 */
export type Spoken = {
  text: string;
  /** 藏在文字、按钮下面的网址 */
  hidden: string[];
  /** 文件名、名片上的名字：只查违禁词，“说明.app”不是网址 */
  names: string[];
  /** 带了图片或视频 */
  media: boolean;
  /** Telegram 一组图片是好几条消息，编号相同 */
  album?: string;
};

type Entity = { type: string; offset: number; length: number; url?: string };
type Button = { url?: string; login_url?: { url?: string }; web_app?: { url?: string } };
type TelegramSaid = {
  text?: string;
  caption?: string;
  entities?: Entity[];
  caption_entities?: Entity[];
  reply_markup?: { inline_keyboard?: Button[][] };
  media_group_id?: string;
};

/** 平台把 readme.md、main.py 也当成网址，说代码的群里很常见 */
const CODE_FILE = /^[^/:?#]+\.(?:md|py|rs)$/i;

function fromTelegram(event: MessageEvent, raw: TelegramSaid): Pick<Spoken, 'text' | 'hidden' | 'album'> {
  const original = raw.text ?? raw.caption ?? '';
  let text = original;
  const hidden: string[] = [];
  for (const { type, offset, length, url } of raw.entities ?? raw.caption_entities ?? []) {
    // 没有用户名的人只能用名字提到，名字里有网址也不怪他
    if (type === 'text_mention') text = text.slice(0, offset) + ' '.repeat(length) + text.slice(offset + length);
    // 平台认出来的网址点得开，结尾少见、我们自己认不出的也要算
    const link = type === 'text_link' ? url : type === 'url' ? original.slice(offset, offset + length) : undefined;
    if (link && !/^tg:\/\/user\?/i.test(link) && !(type === 'url' && CODE_FILE.test(link))) hidden.push(link);
  }
  for (const b of raw.reply_markup?.inline_keyboard?.flat() ?? []) hidden.push(...[b.url, b.login_url?.url, b.web_app?.url].filter((x): x is string => Boolean(x)));
  // 投票、清单和地点也能写字
  const others = event.content.flatMap(({ type, data }) =>
    type === 'custom' && data.kind === 'poll' ? [data.question, ...(data.options as string[])]
    : type === 'custom' && data.kind === 'checklist' ? [data.title, ...(data.tasks as string[])]
    : type === 'location' ? [data.title, data.address]
    : [],
  );
  return { text: [text, ...others].filter(Boolean).join('\n'), hidden, album: raw.media_group_id };
}

/** 去掉提到的人、频道和服务器自己的表情 */
const readDiscord = (text = '') => text.replace(/<(?:@[!&]?|#)\d+>/g, ' ').replace(/<a?:\w+:\d+>/g, '');

const isPicture = ({ type, data }: MessageEvent['content'][number]) =>
  !data.quoted && (type === 'image' || type === 'video' || (type === 'face' && data.kind === 'animation') || (type === 'file' && /^(image|video)\//.test(String(data.mime_type ?? ''))));

export function spokenIn(event: MessageEvent): Spoken {
  const names = event.content.flatMap(({ type, data }) => [data.quoted ? null : data.file_name, type === 'custom' && data.kind === 'contact' ? data.name : null].filter((x): x is string => typeof x === 'string' && x !== ''));
  const media = event.content.some(isPicture);
  const plain = { text: event.content.flatMap((x) => (x.type === 'text' ? [String(x.data.text ?? '')] : [])).join('\n'), hidden: [], names, media };
  if (!event.raw) return plain;
  if (event.platform === 'telegram') return { ...plain, ...fromTelegram(event, event.raw as TelegramSaid) };
  if (event.platform === 'discord' && isGatewayMessage(event.raw)) {
    const { content, message_snapshots = [] } = event.raw.d;
    return { ...plain, text: [content, ...message_snapshots.map((x) => x.message?.content)].map(readDiscord).join('\n') };
  }
  const d = event.platform === 'qq' ? (event.raw as { d?: QQInbound }).d : undefined;
  if (!d) return plain;
  // 引用别人的广告再 @ 机器人时，event.content 里是别人的话
  const mentions = Array.isArray(d.mentions) ? d.mentions.map((m) => m && { ...m, username: undefined, member_nickname: undefined }) : undefined;
  const wrote = { ...d, mentions };
  return { ...plain, text: [plainText(wrote), cardText(d.ark_data)].filter(Boolean).join('\n'), media: media && Array.isArray(d.attachments) && d.attachments.length > 0 };
}
