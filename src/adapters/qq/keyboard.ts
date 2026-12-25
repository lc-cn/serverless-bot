import type { ReplyButton } from '@/lib/bots/reply-extras';

/**
 * 按钮要跟着 Markdown 消息发，单聊和群聊里所有机器人都能用，不用申请。
 * https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html
 */

const MAX_LABEL = 10;
const label = (text: string) => {
  const chars = [...text];
  return chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : text;
};

/** 文字按钮点了等于对方说出这几个字：单聊直接发出，群里先填进输入框，由对方发送 */
function toButton({ text, url }: ReplyButton, i: number, group: boolean) {
  return {
    id: String(i + 1),
    render_data: { label: label(text), visited_label: label(text), style: 1 },
    action: {
      type: url ? 0 : 2,
      permission: { type: 2 },
      data: url ?? text,
      ...(url || group ? {} : { enter: true }),
      unsupport_tips: '当前 QQ 版本点不了按钮，请直接回复文字',
    },
  };
}

/** 字少的两个排一行 */
export function keyboardOf(buttons: ReplyButton[], group: boolean) {
  const perRow = buttons.every((b) => [...b.text].length <= 6) ? 2 : 1;
  const keys = buttons.map((b, i) => toButton(b, i, group));
  const rows = Array.from({ length: Math.ceil(keys.length / perRow) }, (_, i) => ({ buttons: keys.slice(i * perRow, (i + 1) * perRow) }));
  return { content: { rows } };
}

/** 照原样显示普通文字：每行单独成段，行首的 # 和 > 不当成标题和引用 */
export const asMarkdown = (text: string) =>
  text
    .replace(/^(?=[ \t]*[#>])/gm, '\u200B')
    .replace(/([^\n])\n(?=[^\n])/g, '$1\n\n');
