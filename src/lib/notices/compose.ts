import { cleanText, cleanUrl } from './clean';
import type { NoticeItem } from './settings';

/** 把收到的几件事写成一条消息。逐条列出，放不下的写“还有几条” */

const MAX_BODY = 1000;
const MAX_ITEM = 800;
const MAX_LABEL = 40;
/** 清理以后什么都不剩的也算一点，不然很多空的会让服务器一直忙 */
const MIN_ROW = 10;

/** mask：发到群里的，遮住手机号这些 */
function writeItem(item: NoticeItem, alone: boolean, mask: boolean): string {
  const found = mask ? ('found' as const) : undefined;
  const title = cleanText(item.title, { mask: found });
  const url = cleanUrl(item.url, mask);
  const rows = [title && (alone ? title : `· ${title}`)];
  let left = MAX_ITEM - title.length - (url?.length ?? 0);
  for (const { label, value, personal } of item.lines ?? []) {
    const row = `${label ? `${cleanText(label, { max: MAX_LABEL, mask: found })}：` : ''}${cleanText(value, { mask: mask && personal ? 'all' : found })}`;
    if ((left -= Math.max(MIN_ROW, row.length + 1)) < 0) {
      rows.push('…');
      break;
    }
    rows.push(row);
  }
  if (url) rows.push(url);
  return rows.filter(Boolean).join('\n');
}

export const readsChinese = (...texts: string[]) => /\p{Script=Han}/u.test(texts.join(''));

/** more：除了 items，来源那边还有几条没列出来 */
export function composeNotice(name: string, items: readonly NoticeItem[], { more = 0, mask }: { more?: number; mask: boolean }): string {
  const zh = readsChinese(name, ...items.map((x) => x.title));
  const parts: string[] = [];
  let size = 0;
  for (const item of items) {
    const part = writeItem(item, items.length === 1 && !more, mask);
    if (parts.length && size + part.length > MAX_BODY) break;
    parts.push(part);
    size += Math.max(MIN_ROW, part.length + 1);
  }
  const rest = items.length - parts.length + more;
  if (rest > 0) parts.push(zh ? `还有 ${rest} 条` : `${rest} more`);
  return [`【${cleanText(name, { links: true })}】`, ...parts].join('\n');
}
