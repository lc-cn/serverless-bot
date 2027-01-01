import type { NoticeItem } from '../settings';
import { isObject } from './fields';

/** 其他软件：认得 Uptime Kuma，飞书、企业微信、钉钉、Slack 机器人的格式，以及写了 title、text 的 */

type Json = Record<string, unknown>;
const obj = (x: unknown): Json => (isObject(x) ? x : {});
const list = (x: unknown): Json[] => (Array.isArray(x) ? x.filter(isObject) : []);
const str = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');
const first = (body: Json, keys: readonly string[]) => keys.map((k) => str(body[k])).find(Boolean) ?? '';
const MAX_LINES = 20;

/** 去掉排版的记号，留下字。网址由后面统一去掉 */
const plain = (text: string) =>
  text
    .slice(0, 8000)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:font|at|b|i|strong)\b[^<>]{0,200}>/gi, '')
    // Slack 把链接写成 <网址|文字>
    .replace(/<https?:\/\/[^|<>\s]{1,500}\|([^<>]{1,300})>/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?)/gm, '')
    .replace(/\*\*|__|`/g, '');

/** 第一行当标题 */
function item(title: string, text = '', url = ''): NoticeItem | null {
  const [head, ...rest] = plain([title, text].filter(Boolean).join('\n'))
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!head) return null;
  return { title: head, ...(url ? { url } : {}), ...(rest.length ? { lines: rest.slice(0, MAX_LINES).map((value) => ({ value })) } : {}) };
}

function uptimeKuma(body: Json, zh: boolean): NoticeItem | null {
  if (typeof body.msg !== 'string' || !('heartbeat' in body) || !('monitor' in body)) return null;
  const beat = obj(body.heartbeat);
  const name = str(obj(body.monitor).name);
  const said = name ? ({ 0: zh ? '打不开了' : 'is down', 1: zh ? '恢复了' : 'is up again' } as Record<string, string>)[String(beat.status)] : undefined;
  // 点“测试”时没有 heartbeat
  return said ? item(`${name} ${said}`, str(beat.msg)) : item(body.msg);
}

/** 飞书的富文本：一段里有几截 */
const postText = (content: unknown) =>
  (Array.isArray(content) ? content : [])
    .slice(0, MAX_LINES)
    .map((row) => list(row).map((x) => str(x.text)).join(''))
    .join('\n');

function feishu(body: Json): NoticeItem | null {
  const content = obj(body.content);
  if (body.msg_type === 'text') return item(str(content.text));
  if (body.msg_type === 'post') {
    const post = obj(content.post);
    const said = obj(post.zh_cn ?? Object.values(post)[0]);
    return item(str(said.title), postText(said.content));
  }
  if (body.msg_type !== 'interactive') return null;
  const card = obj(body.card);
  const parts = [...list(card.elements), ...list(obj(card.body).elements)].map((x) => str(x.content) || str(obj(x.text).content));
  return item(str(obj(obj(card.header).title).content), parts.filter(Boolean).join('\n'));
}

/** 企业微信和钉钉都用 msgtype */
function msgtype(body: Json): NoticeItem | null {
  const kind = str(body.msgtype);
  const part = obj(body[kind]);
  const article = list(part.articles)[0] ?? list(part.links)[0];
  if (article) return item(str(article.title), str(article.description), str(article.url) || str(article.messageURL));
  return item(str(part.title), str(part.text) || str(part.content), str(part.messageUrl) || str(part.singleURL));
}

function slack(body: Json): NoticeItem | null {
  const attached = list(body.attachments)[0] ?? {};
  const blocks = list(body.blocks).map((x) => str(obj(x.text).text)).filter(Boolean);
  const text = str(body.text);
  if (!('attachments' in body) && !('blocks' in body)) return null;
  // 有 blocks 时 text 只是给通知栏看的概括，内容是重复的
  return item(blocks.length ? '' : text, blocks.length ? blocks.join('\n') : [str(attached.title), str(attached.text) || str(attached.fallback)].filter(Boolean).join('\n'), str(attached.title_link));
}

/** 认不出来时返回 null，由主人自己选要发哪几项 */
export function readKnown(input: unknown, zh: boolean): NoticeItem | null {
  if (typeof input === 'string') return item(input);
  if (!isObject(input)) return null;
  const known = uptimeKuma(input, zh) ?? (typeof input.msg_type === 'string' ? feishu(input) : null) ?? (typeof input.msgtype === 'string' ? msgtype(input) : null) ?? slack(input);
  if (known) return known;
  const title = first(input, ['title', 'subject']);
  const text = first(input, ['text', 'message', 'content', 'body', 'msg', 'description', 'summary']);
  return title || text ? item(title, text, first(input, ['url', 'link'])) : null;
}
