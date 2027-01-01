import { findLinks } from '@/lib/groups/text';

/** 和 AI 说话时的几样写法。不碰数据库，考题也用 */

export const MAX_TEXT = 6000;
const DAYS = 21;
const DAY_MS = 86_400_000;

/** 今天起三周的“日期 星期”，AI 照着查，不自己算 */
export function dayTable(timeZone: string, now: number): string {
  const name = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'short' });
  const today = Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)}T00:00:00Z`);
  return Array.from({ length: DAYS }, (_, i) => `${new Date(today + i * DAY_MS).toISOString().slice(0, 10)} ${name.format(today + i * DAY_MS)}`).join('\n');
}

/** 内容里自己写的结束标记去掉，免得后面的被当成他说的 */
export const asSource = (text: string) => `<转来的内容>\n${text.replace(/<\/?转来的内容>/g, '')}\n</转来的内容>`;
/** 它说做好了，其实什么都没做 */
export const CLAIMS = /(?:已经?|都|帮你|给你|为你|替你)[^。！？!?\n，,]{0,12}(?:设好|设置好|设定好|记下|记好|记住|保存|安排|删掉|删除|改好|改成|取消)|(?:设好|记下|记好|安排好|改好|删掉|取消)(?:了|啦)|到时候?(?:会)?(?:提醒|叫)你|\b(?:I(?:'|’)ve|I have|done[,.!]? I)\b[^.!?\n]{0,30}\b(?:set|saved|noted|scheduled|deleted|removed|changed|added)\b|\bI(?:'|’)ll remind you\b/i;

/** 去掉他没发过、资料里也没有的网址：多半是编的，也可能是别人让它带上的 */
export function withoutNewLinks(text: string, known: string): string {
  for (const { text: link, from, to } of findLinks(text).reverse()) if (!known.includes(link)) text = text.slice(0, from) + text.slice(to);
  return text.trim();
}
