import { MAX_BUTTONS, withExtras, type ReplyButton } from '@/lib/bots/reply-extras';
import type { Message } from '@/types';

/** 平台最多放六个按钮 */
export const toMessage = ({ text, buttons = [] }: { text: string; buttons?: ReplyButton[] }): Message => withExtras([{ type: 'text', data: { text } }], { buttons: buttons.slice(0, MAX_BUTTONS) }, () => '');

/** 贴过来的短通知：开头有【】，或者是对着一群人说的 */
export const isNotice = (text: string): boolean => /^\s*(?:【[^】]{2,20}】|\[[^\]\n]{2,30}\]|(?:紧急|重要)?通知[:：\n]|(?:温馨|重要|友情)(?:提醒|提示))|^.{0,6}(?:各位|尊敬的|亲爱的)|^\s*(?:家长|同学|同事|业主|老师|大家)(?:们|朋友们?)?(?:[:：,，]|.{0,2}好)/.test(text);
