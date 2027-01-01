import { MAX_BUTTONS, withExtras, type ReplyButton } from '@/lib/bots/reply-extras';
import type { Message } from '@/types';

/** 平台最多放六个按钮 */
export const toMessage = ({ text, buttons = [] }: { text: string; buttons?: ReplyButton[] }): Message => withExtras([{ type: 'text', data: { text } }], { buttons: buttons.slice(0, MAX_BUTTONS) }, () => '');

/** 对着自己的助手说的，不是通知 */
const TO_ME = /(?:提醒|叫|喊|催|通知|告诉|帮|发|跟|给)(?:一下|一声)?我|记一下|记住|我记|本人|[别不]用?再?催|做完了|完成了|^\s*(?:我|你)/;
const TO_ALL = /^\s*(?:【[^】]{2,20}】|\[[^\]\n]{2,30}\]|(?:紧急|重要)?通知[:：\n]|(?:温馨|重要|友情)(?:提醒|提示))|^.{0,6}(?:各位|尊敬的|亲爱的)(?=[\s\S]{6})|^\s*(?:家长|同学|同事|业主|大家)(?:们|朋友们?)?(?:[:：,，]|好[,，!！:：\s](?=[\s\S]{6}))/;
const ASKS = /收到(?:请|的)?回复|请(?:各位|大家|家长|同学|业主|于|务必|携带|提前|自备|给孩子|让孩子|准时|及时|按时)|务必|(?:前|之前)(?:交|缴|还款|提交|上交|完成|报名)|截止|账单已出/;
/** 贴过来的短通知：对着一群人说的，或者在要求别人做什么。只有要求的，短短一句多半是他自己说的 */
export const isNotice = (text: string): boolean => !TO_ME.test(text) && (TO_ALL.test(text) || (ASKS.test(text) && (text.length >= 40 || /\n|【/.test(text.trim()))));
