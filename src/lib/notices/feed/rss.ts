import { absolute, digest, plain, scan, type Found } from './scan';

/** 网站自带的更新列表：RSS 2.0、RSS 1.0 和 Atom */

const ROOTS = ['rss', 'feed', 'rdf:rdf'];
const MAX_ITEMS = 100;
const MAX_READ = 2000;
const MAX_FIELD = 4000;
const MAX_TITLE = 200;
const DATES = ['pubdate', 'published', 'dc:date', 'updated', 'date'];
const WANTED = new Set(['title', 'link', 'guid', 'id', 'description', 'summary', 'content', ...DATES]);

type Raw = Record<string, string>;

/** 不是更新列表时返回 null。cut：内容没读完，最后一条可能只有一半 */
export function parseFeed(source: string, base: string, cut = false): { name: string; items: Found[] } | null {
  let root: string | undefined;
  const path: string[] = [];
  const all: Raw[] = [];
  const site: Raw = {};
  /** 正在读的这条，以及它在第几层 */
  let item: Raw | null = null;
  let level = 0;
  let field: string | null = null;
  const put = (name: string, text: string) => {
    const to = item ?? site;
    if ((to[name] ?? '').length < MAX_FIELD) to[name] = (to[name] ?? '') + text.slice(0, MAX_FIELD);
  };
  try {
    scan(source, true, {
      open(tag, attribs) {
        root ??= tag;
        if (!ROOTS.includes(root)) throw new NotFeedError();
        path.push(tag);
        if (!item && (tag === 'item' || tag === 'entry')) {
          if (all.length >= MAX_READ) throw new EnoughError();
          item = {};
          level = path.length;
          return;
        }
        // 只看直接写在这条下面的，图片、转载来源里也有标题
        const direct = item ? path.length === level + 1 : path.length === (root === 'feed' ? 2 : 3) && (root === 'feed' || path[1] === 'channel');
        if (!direct || !WANTED.has(tag)) return;
        const to = item ?? site;
        if (tag === 'link' && attribs.href) {
          if ((attribs.rel ?? 'alternate') === 'alternate') to.link ??= attribs.href;
          return;
        }
        // 同一项写了两遍的，用第一遍
        if (to[tag] === undefined) field = tag;
        if (tag === 'guid' && attribs.isPermaLink === 'false') to.opaque = '1';
      },
      close() {
        if (item && path.length === level) {
          all.push(item);
          item = null;
        }
        if (path.length === (item ? level + 1 : root === 'feed' ? 2 : 3)) field = null;
        path.pop();
      },
      text(text) {
        if (field) put(field, text);
      },
    });
  } catch (e) {
    if (e instanceof NotFeedError) return null;
    if (!(e instanceof EnoughError)) throw e;
  }
  if (!root || !ROOTS.includes(root)) return null;
  // 没读完时，最后一条是解析器替它收的尾
  if (cut) all.pop();

  const home = absolute(site.link, base) ?? base;
  const items = all.flatMap((raw): Found[] => {
    const title = (plain(raw.title ?? '') || plain(raw.description ?? raw.summary ?? raw.content ?? '')).slice(0, MAX_TITLE);
    const id = (raw.guid ?? raw.id ?? '').trim();
    const url = absolute(raw.link, home) ?? (raw.guid && !raw.opaque && /^https?:/i.test(id) ? absolute(id, home) : undefined);
    if (!title && !url) return [];
    const when = DATES.map((x) => raw[x]?.trim()).find(Boolean) ?? '';
    const at = Date.parse(when);
    // 换了编号的写法，标题、网址和时间都没变的还是同一条
    const keys = [`id\n${id || url || title}`, `same\n${title}\n${url ?? ''}\n${when}`];
    return [{ title: title || url!, url, keys: keys.map(digest), ...(Number.isNaN(at) ? {} : { at }) }];
  });
  // 有的把旧的放在前面
  if (items.every((x) => x.at !== undefined)) items.sort((a, b) => b.at! - a.at!);
  return { name: plain(site.title ?? ''), items: items.slice(0, MAX_ITEMS) };
}

class NotFeedError extends Error {}
class EnoughError extends Error {}
