export type TelegramEntity = {
  type: string;
  /** 按 UTF-16 计算，和 JavaScript 字符串的长度一致 */
  offset: number;
  length: number;
  url?: string;
  user?: { id: number };
};

/** 代码块、行内代码、加粗、链接、标题。没有成对的符号当普通文字 */
const MARKS = /```(?:[\w+-]{1,20}\n|\n)?([\s\S]+?)```|`([^`\n]{1,500})`|\*\*(?=\S)([^*\n]{1,1000})(?<=\S)\*\*|\[([^[\]\n]{1,300})\]\((https?:\/\/[^\s()]{1,1000})\)|^#{1,6}[ \t]+(.+)$/gm;

/** 把 AI 常写的 Markdown 换成 Telegram 的样式。用位置标样式，不用 parse_mode：那种写法有一个符号没转义，整条都发不出去 */
export function formatText(
  source: string,
  /** links：文字下面藏着网址，只用在回给对方的话里；转告主人的话里可能有客人写的假链接 */
  { links = true, headings = true } = {},
): { text: string; entities: TelegramEntity[] } {
  let text = '';
  const entities: TelegramEntity[] = [];
  const add = (type: string, inner: string, extra: Partial<TelegramEntity> = {}, nested = false) => {
    const part = nested ? formatText(inner, { links, headings: false }) : { text: inner, entities: [] };
    const offset = text.length;
    if (part.text) entities.push({ type, offset, length: part.text.length, ...extra });
    // 标题里又写了加粗的，不重复标
    entities.push(...part.entities.filter((e) => e.type !== type).map((e) => ({ ...e, offset: e.offset + offset })));
    text += part.text;
  };
  let last = 0;
  for (const match of source.matchAll(MARKS)) {
    const [whole, block, code, bold, label, url, heading] = match;
    if ((label !== undefined && !links) || (heading !== undefined && !headings)) continue;
    text += source.slice(last, match.index);
    last = match.index + whole.length;
    if (block !== undefined) add('pre', block.replace(/\n$/, ''));
    else if (code !== undefined) add('code', code);
    else if (bold !== undefined) add('bold', bold, {}, true);
    else if (label !== undefined) add('text_link', label, { url });
    else add('bold', heading, {}, true);
  }
  return { text: text + source.slice(last), entities };
}

/** 长文字拆成几条后，每条自己的样式 */
export function entitiesOf(entities: TelegramEntity[], start: number, length: number): TelegramEntity[] {
  return entities.flatMap((e) => {
    const from = Math.max(e.offset, start);
    const to = Math.min(e.offset + e.length, start + length);
    return to > from ? [{ ...e, offset: from - start, length: to - from }] : [];
  });
}
