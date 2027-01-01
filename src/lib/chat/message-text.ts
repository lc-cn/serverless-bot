import type { ReplyButton } from '@/lib/bots/reply-extras';
import type { Message } from '@/types';

/** 发到飞书、企业微信、钉钉的群：那边只收文字，打开网页的按钮写成网址，图片和其余按钮不写 */
export function plainText(message: Message): string {
  const links = message.flatMap((seg) => (seg.type === 'buttons' ? (seg.data as { buttons: ReplyButton[] }).buttons.filter((b) => b.url) : []));
  const text = messageText(message.filter((seg) => seg.type !== 'image' && seg.type !== 'buttons'));
  return [text, ...links.map((b) => `${b.text} ${b.url}`)].filter(Boolean).join('\n') || messageText(message);
}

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
