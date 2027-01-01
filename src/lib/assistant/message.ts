import { MAX_BUTTONS, withExtras, type ReplyButton } from '@/lib/bots/reply-extras';
import type { Message } from '@/types';

/** 平台最多放六个按钮 */
export const toMessage = ({ text, buttons = [] }: { text: string; buttons?: ReplyButton[] }): Message => withExtras([{ type: 'text', data: { text } }], { buttons: buttons.slice(0, MAX_BUTTONS) }, () => '');
