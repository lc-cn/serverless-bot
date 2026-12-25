import type { ReplyButton } from '@/lib/bots/reply-extras';
import type { Message } from '@/types';

/** 一条消息写成文字，存进聊天记录 */
export function messageText(message: Message): string {
  return message
    .map((seg) => {
      const data = seg.data as { text?: string; userId?: string; name?: string };
      if (seg.type === 'text') return data.text ?? '';
      if (seg.type === 'at') return `@${data.name || data.userId || ''}`;
      if (seg.type === 'image') return '[图片]\n';
      if (seg.type === 'buttons') return `\n[按钮] ${(seg.data as { buttons: ReplyButton[] }).buttons.map((b) => b.text).join(' / ')}`;
      return `[${seg.type}]`;
    })
    .join('')
    .trim();
}
