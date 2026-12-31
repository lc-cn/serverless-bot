import { db } from '@/lib/data-layer';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { newBotMessageId } from '@/lib/chat/ai-message';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { messageText } from '@/lib/chat/message-text';
import { contentOf, plainMessageId, saveMessage } from '@/lib/persistence/chat-store';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { Message, SendResult } from '@/types';
import { visitorImagePath } from './images';
import { stopTyping } from './typing';

export type WebMessage = {
  id: string;
  by: 'visitor' | 'bot' | 'person';
  text: string;
  at: number;
  images?: string[];
  buttons?: ReplyButton[];
};

const PAGE = 100;
const CAP = 500;
/** 除了图片、按钮和引用，其余的写成文字 */
const textOf = (content: Message) => messageText(content.filter((seg) => !['image', 'buttons', 'reply'].includes(seg.type)));
/** 我们自己的图片用相对地址，窗口开在哪个域名都能看 */
const samePath = (url: string) => {
  const site = getPublicAppUrl();
  return site && url.startsWith(`${site}/`) ? url.slice(site.length) : url;
};
const imagesOf = (content: Message) => content.flatMap((seg) => (seg.type === 'image' && seg.data.url ? [samePath(String(seg.data.url))] : []));

/** 访客说的一条消息 */
export function visitorContent(botId: string, { text, image }: { text: string; image?: string }): { content: Message; rawContent: string } {
  return {
    content: [
      ...(image ? [{ type: 'image' as const, data: { url: visitorImagePath(botId, image), file: image } }] : []),
      ...(text ? [{ type: 'text' as const, data: { text } }] : []),
    ],
    rawContent: [image ? '[图片]' : '', text].filter(Boolean).join('\n'),
  };
}

/** 先存好访客说的话，再告诉窗口收到了。处理消息时会按编号认出来，不会存两次 */
export async function saveVisitorMessage(botId: string, visitorId: string, id: string, said: { text: string; image?: string }): Promise<void> {
  const { content, rawContent } = visitorContent(botId, said);
  const peer = { peerType: 'contact' as const, peerId: visitorId };
  await saveMessage({ platform: 'web', botId, ...peer, message: { id, role: 'user', text: rawContent, timestamp: Date.now(), ...peer, content: said.image ? content : undefined }, cap: CAP });
}

/** 访客的窗口从聊天记录里取回复，写进去就是发出去了 */
export async function saveWebReply(botId: string, visitorId: string, message: Message, by: 'bot' | 'person', name?: string): Promise<SendResult> {
  const text = messageText(message);
  if (!text) return { success: false, error: '消息是空的' };
  const id = by === 'person' ? `${OWNER_MESSAGE}${crypto.randomUUID()}` : newBotMessageId();
  const peer = { peerType: 'contact' as const, peerId: visitorId };
  const plain = message.every((seg) => seg.type === 'text');
  try {
    await saveMessage({ platform: 'web', botId, ...peer, message: { id, role: 'bot', text, timestamp: Date.now(), ...peer, from: name, content: plain ? undefined : message }, cap: CAP });
    stopTyping(botId, visitorId);
    return { success: true, messageId: id };
  } catch (e) {
    console.error('[webchat] save reply failed', e);
    return { success: false, error: '没有存进聊天记录' };
  }
}

/** 访客自己的会话，旧的在前。since 之后（含）的都给，窗口按编号去重 */
export async function listWebMessages(botId: string, visitorId: string, since: number): Promise<WebMessage[]> {
  const rows = await db.query<{ id: string; role: string; content: string; raw_data: string | null; created_at: string }>(
    `SELECT id, role, content, raw_data, created_at FROM messages
     WHERE bot_id = ? AND peer_id = ? AND platform = 'web' AND peer_type = 'contact' AND created_at >= ?
     ORDER BY created_at DESC LIMIT ${PAGE}`,
    [botId, visitorId, new Date(since).toISOString()],
  );
  return rows.reverse().map((row) => {
    const id = plainMessageId(row.id);
    const content = contentOf(row.raw_data);
    const { buttons } = extrasOf(content ?? []);
    const images = imagesOf(content ?? []);
    return {
      id,
      by: row.role === 'user' ? 'visitor' : id.startsWith(OWNER_MESSAGE) ? 'person' : 'bot',
      text: content ? textOf(content) : row.content,
      at: new Date(row.created_at).getTime(),
      ...(images.length ? { images } : {}),
      ...(buttons.length ? { buttons } : {}),
    };
  });
}
