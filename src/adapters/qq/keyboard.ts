import { callbackOf, type ReplyButton } from '@/lib/bots/reply-extras';

/**
 * 按钮要跟着 Markdown 消息发，单聊和群聊里所有机器人都能用，不用申请。
 * https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html
 */

const MAX_LABEL = 10;
const label = (text: string) => {
  const chars = [...text];
  return chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : text;
};

/**
 * 文字按钮点了等于对方说出这几个字：单聊直接发出，群里先填进输入框，由对方发送。
 * 带编号的点了只通知机器人；收不到点击时（hearsTaps）也当成文字按钮
 */
function toButton(button: ReplyButton, i: number, group: boolean, taps: boolean) {
  const { text, url } = button;
  const silent = !url && taps && button.data !== undefined;
  return {
    id: String(i + 1),
    render_data: { label: label(text), visited_label: label(text), style: 1 },
    action: {
      type: url ? 0 : silent ? 1 : 2,
      permission: { type: 2 },
      data: url ?? (silent ? callbackOf(button) : text),
      ...(url || group || silent ? {} : { enter: true }),
      unsupport_tips: '当前 QQ 版本点不了按钮，请直接回复文字',
    },
  };
}

/** 字少的两个排一行；QQ 最多 5 行，放不下时也排两个 */
const MAX_ROWS = 5;
export function keyboardOf(buttons: ReplyButton[], group: boolean, taps = false) {
  const perRow = buttons.length > MAX_ROWS || buttons.every((b) => [...b.text].length <= 6) ? 2 : 1;
  const keys = buttons.map((b, i) => toButton(b, i, group, taps));
  const rows = Array.from({ length: Math.ceil(keys.length / perRow) }, (_, i) => ({ buttons: keys.slice(i * perRow, (i + 1) * perRow) }));
  return { content: { rows } };
}

/**
 * 照原样显示普通文字：每行单独成段，不当成标题、引用、分隔线、加粗、链接或 QQ 的标签。
 * 文字里可能有客人的名字，不能让它变成机器人发出的链接。官方没有写转义的办法，所以插入看不见的空格来隔开。
 */
export const asMarkdown = (text: string) =>
  text
    .replaceAll('*', '＊')
    .replaceAll('](', ']\u200B(')
    .replace(/<(?=\S)/g, '<\u200B')
    .replace(/~(?=~)|`/g, '$&\u200B')
    .replace(/^(?=[ \t]*(?:[#>]|[-_=]{3}))/gm, '\u200B')
    .replace(/([^\n])\n(?=[^\n])/g, '$1\n\n');
