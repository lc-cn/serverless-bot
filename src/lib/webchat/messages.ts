import { db } from '@/lib/data-layer';
import { extrasOf, type ReplyButton } from '@/lib/bots/reply-extras';
import { OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { contentOf, plainMessageId } from '@/lib/persistence/chat-store';
import type { Message } from '@/types';

export type WebMessage = {
  id: string;
  by: 'visitor' | 'bot' | 'person';
  text: string;
  at: number;
  image?: string;
  buttons?: ReplyButton[];
};

const PAGE = 100;
const textOf = (content: Message) => content.map((seg) => (seg.type === 'text' ? String((seg.data as { text?: string }).text ?? '') : '')).join('').trim();
/** 图片是我们自己的，窗口也开在同一个网站上，用相对地址就行 */
const samePath = (url: string) => url.replace(/^https?:\/\/[^/]+(?=\/api\/)/, '');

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
    const { image, buttons } = extrasOf(content ?? []);
    return {
      id,
      by: row.role === 'user' ? 'visitor' : id.startsWith(OWNER_MESSAGE) ? 'person' : 'bot',
      text: content ? textOf(content) : row.content,
      at: new Date(row.created_at).getTime(),
      ...(image ? { image: samePath(image) } : {}),
      ...(buttons.length ? { buttons } : {}),
    };
  });
}
