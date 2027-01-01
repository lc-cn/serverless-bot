import { absolute, digest, scan, tidy, type Found } from './scan';

/** 从网页上认出文章列表：同一个容器里，一行行写法一样的“链接加标题”是一组 */

type Node = { n: number; tag: string; id: string; cls: string; parent: Node | null; /** 里面写着日期 */ date?: boolean };
type Link = { node: Node; url: string; title: string; weight: number };

const MAX_LINKS = 3000;
const MAX_TITLE = 200;
/** 见过的最多记 500 个，一页要放得下 */
const MAX_ITEMS = 300;
/** 往上看几层找容器。老网站一行就是一个表格 */
const LEVELS = 8;
const MIN_ROWS = 3;
/** 标题至少多长：一个汉字算 1，字母算 0.4 */
const MIN_WEIGHT = 5;

const DATE = /(?:19|20)\d\d\s?[-/.年]\s?\d{1,2}(?:\s?[-/.月]\s?\d{1,2}日?)?|(?<!\d)(?:0?[1-9]|1[0-2])\s?[-/.月]\s?(?:0[1-9]|[12]\d|3[01])日?(?!\d)/;
const ONLY_DATE = new RegExp(`^[\\[(（【]?(?:${DATE.source})[\\])）】]?(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?$`);
/** 标题前后写着的日期：带年份的，或者放在括号里的 */
const AROUND = /^(?:[\[(（【]?(?:19|20)\d\d[-/.年]\d{1,2}[-/.月]\d{1,2}日?[\])）】]?|[\[(（【]\d{1,2}[-/.月]\d{1,2}日?[\])）】])\s*|\s*(?:[\[(（【]?(?:19|20)\d\d[-/.年]\d{1,2}[-/.月]\d{1,2}日?[\])）】]?|[\[(（【]\d{1,2}[-/.月]\d{1,2}日?[\])）】])$/g;
/** 菜单、页脚、友情链接这些 */
const CHROME = /(?:^|[-_ ])(?:nav|navbar|menu|submenu|foot|footer|breadcrumb|crumbs?|friend|friendlinks?|sitemap|copyright|pagination|pager|banner)(?:$|[-_ \d])/i;
const BLOCK = /^(?:div|p|li|ul|ol|dl|dt|dd|tr|td|h\d|br|time|section|article)$/;
const SILENT = /^(?:script|style|noscript|template|svg|select|textarea|title)$/;
const HIDES_REST = /(?:\.\.\.|…)$/;

const weightOf = (text: string) => Array.from(text).reduce((sum, c) => sum + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(c) ? 1 : /[\p{L}\p{N}]/u.test(c) ? 0.4 : 0), 0);

/** 每次打开都会变的部分不算在网址里 */
function keyOf(address: string): string {
  const url = new URL(address);
  url.pathname = url.pathname.replace(/;jsessionid=[^/;]*/i, '');
  for (const name of [...url.searchParams.keys()]) if (/^(?:utm_\w+|jsessionid|phpsessid|spm|_t|timestamp)$/i.test(name)) url.searchParams.delete(name);
  // 只是跳到页面中间的不算，#/news/1 这种是另一篇
  if (!/^#[!/]/.test(url.hash)) url.hash = '';
  // 有的链接一会儿带 www 一会儿不带，http 和 https 也常常混着写
  return `${url.host.replace(/^www\./, '')}${url.pathname}${url.search}${url.hash}`;
}

type Page = { title: string; links: Link[]; feeds: string[]; short: { title: string; url: string }[] };

function readLinks(source: string, address: string): Page {
  const root: Node = { n: 0, tag: '', id: '', cls: '', parent: null };
  let count = 0;
  let base = address;
  let node = root;
  let pageTitle = '';
  let anchor: { node: Node; href?: string; hint: string; text: string } | null = null;
  const links: Link[] = [];
  const short: Page['short'] = [];
  const feeds: string[] = [];

  const finish = () => {
    if (!anchor) return;
    const { href, hint, text, node: at } = anchor;
    anchor = null;
    const url = absolute(href, base);
    if (!url) return;
    const shown = tidy(text).replace(AROUND, '').replace(/^[·•>»◆■□▪●\-\s]+/, '');
    const title = (!shown || (HIDES_REST.test(shown) && hint.length > shown.length) ? hint || shown : shown).slice(0, MAX_TITLE);
    const weight = weightOf(title);
    if (weight < MIN_WEIGHT) {
      if (title && short.length < MAX_LINKS) short.push({ title, url });
    } else if (links.length < MAX_LINKS && keyOf(url) !== keyOf(address)) links.push({ node: at, url, title, weight });
  };

  scan(source, false, {
    open(tag, attribs) {
      node = { n: ++count, tag, id: attribs.id ?? '', cls: tidy(attribs.class ?? ''), parent: node };
      if (tag === 'base' && attribs.href) base = absolute(attribs.href, address) ?? base;
      else if (tag === 'link' && /\balternate\b/i.test(attribs.rel ?? '') && /^application\/(?:rss|atom|rdf)\+xml/i.test(attribs.type ?? '')) {
        const url = absolute(attribs.href, base);
        // 评论的更新不是文章
        if (url && feeds.length < 10 && !/comments?\b|评论/i.test(`${url} ${attribs.title ?? ''}`)) feeds.push(url);
      } else if (tag === 'a') {
        finish();
        anchor = { node, href: attribs.href, hint: tidy(attribs.title ?? ''), text: '' };
      } else if (anchor) {
        if (tag === 'img') anchor.hint ||= tidy(attribs.alt ?? '');
        else if (BLOCK.test(tag)) anchor.text += ' ';
      }
    },
    close() {
      if (node === anchor?.node) finish();
      else if (anchor && BLOCK.test(node.tag)) anchor.text += ' ';
      node = node.parent ?? root;
    },
    text(text) {
      if (node.tag === 'title' && pageTitle.length < MAX_TITLE) pageTitle += text;
      if (SILENT.test(node.tag) || !text.trim()) {
        if (anchor && !SILENT.test(node.tag)) anchor.text += ' ';
        return;
      }
      const piece = text.trim().slice(0, 1000);
      if (DATE.test(piece)) for (let up: Node | null = node, i = 0; up && i < LEVELS && !up.date; up = up.parent, i++) up.date = true;
      // 日期单独写在一个标签里的，不算标题
      if (anchor && anchor.text.length < 1000 && !ONLY_DATE.test(piece)) anchor.text += text.slice(0, 1000);
    },
  });
  finish();
  return { title: tidy(pageTitle), links, feeds, short };
}

export type Group = { key: string; /** 位置一样的里面排第几 */ index: number; items: Found[]; score: number };

/** 容器在网页里的位置。编号里常常有会变的数字，不用 */
function placeOf(node: Node): string {
  const parts: string[] = [];
  for (let up: Node | null = node; up?.parent; up = up.parent) parts.push(`${up.tag}${/^[a-z_-]+$/i.test(up.id) ? `#${up.id}` : ''}${up.cls ? `.${up.cls.replaceAll(' ', '.')}` : ''}`);
  return parts.reverse().join('>');
}

function inChrome(node: Node): boolean {
  for (let up: Node | null = node; up; up = up.parent) if (/^(?:nav|footer)$/.test(up.tag) || CHROME.test(up.cls) || CHROME.test(up.id)) return true;
  return false;
}

type Step = { box: Node; row: Node; rel: string; /** 并排的几个同样的容器算一个：有的网站每五条放一个 ul */ same: string };
function* stepsOf(link: Link): Generator<Step> {
  let row = link.node;
  let rel = 'a';
  for (let i = 0; i < LEVELS && row.parent; i++) {
    const box = row.parent;
    yield { box, row, rel, same: `${box.parent?.n ?? -1}|${box.tag}|${box.cls}|${rel}` };
    rel = `${box.tag}>${rel}`;
    row = box;
  }
}

function groupsOf(links: Link[], host: string): Group[] {
  // 先数每个容器里写法一样的有几行，够多的才算列表
  const rows = new Map<string, Set<number>>();
  const lists = new Set<string>();
  for (const link of links)
    for (const { box, row, rel, same } of stepsOf(link)) {
      const key = `${box.n}|${rel}`;
      const seen = rows.get(key) ?? new Set();
      rows.set(key, seen.add(row.n));
      if (seen.size >= MIN_ROWS) lists.add(same);
    }
  // 每个链接归到离它最近的那个列表
  const groups = new Map<string, { box: Node; rel: string; links: Link[]; dated: number }>();
  for (const link of links)
    for (const { box, row, rel, same } of stepsOf(link)) {
      if (!lists.has(same)) continue;
      const group = groups.get(same) ?? { box, rel, links: [], dated: 0 };
      groups.set(same, group);
      group.links.push(link);
      if (row.date) group.dated++;
      break;
    }

  const places = new Map<string, number>();
  const found: (Group & { chrome: boolean })[] = [];
  for (const { box, rel, links: own, dated } of groups.values()) {
    const key = digest(`${placeOf(box)}|${rel}`);
    const index = places.get(key) ?? 0;
    places.set(key, index + 1);
    const items = new Map<string, Found>();
    for (const { url, title } of own) {
      const id = digest(keyOf(url));
      if (!items.has(id)) items.set(id, { title, url, keys: [id] });
    }
    if (items.size < MIN_ROWS) continue;
    const length = own.reduce((sum, x) => sum + Math.min(30, x.weight), 0) / own.length;
    const away = own.filter((x) => new URL(x.url).host.replace(/^www\./, '').split('.').slice(-2).join('.') !== host).length / own.length;
    found.push({ key, index, items: [...items.values()].slice(0, MAX_ITEMS), score: Math.min(20, items.size) + 15 * (dated / own.length) + length - 15 * away, chrome: inChrome(box) });
  }
  // 菜单只在没有别的时候才算
  const body = found.filter((x) => !x.chrome);
  const ranked = (body.length ? body : found).sort((a, b) => b.score - a.score);
  // 图片、标题各有一个链接的，同一批网址只留一组
  const kept: Group[] = [];
  for (const { key, index, items, score } of ranked.slice(0, 100)) {
    const group = { key, index, items, score };
    const urls = new Set(group.items.map((x) => x.keys[0]));
    if (!kept.some((k) => k.items.filter((x) => urls.has(x.keys[0])).length > urls.size * 0.7)) kept.push(group);
  }
  return kept;
}

const NEWS = /通知|公告|新闻|动态|资讯|公示|要闻|news|announcement|blog|updates/i;

export type PageLook = { title: string; feeds: string[]; groups: Group[]; suggest: { title: string; url: string }[] };

export function readListPage(source: string, address: string): PageLook {
  const { title, links, feeds, short } = readLinks(source, address);
  const host = new URL(address).host.replace(/^www\./, '').split('.').slice(-2).join('.');
  const suggest = new Map<string, { title: string; url: string }>();
  for (const x of short) if (NEWS.test(x.title) && keyOf(x.url) !== keyOf(address) && suggest.size < 6) suggest.set(keyOf(x.url), suggest.get(keyOf(x.url)) ?? x);
  return { title, feeds: [...new Set(feeds)], groups: groupsOf(links, host), suggest: [...suggest.values()] };
}

/** 找回主人选的那一组。网页改了一点、位置对不上时，看哪一组里大多是见过的 */
export function pickList(groups: readonly Group[], list: { key: string; index: number }, seen: ReadonlySet<string> | null): Group | null {
  const known = (g: Group) => (seen ? g.items.filter((x) => x.keys.some((k) => seen.has(k))).length : 0);
  const same = groups.filter((g) => g.key === list.key).sort((a, b) => known(b) - known(a) || Number(b.index === list.index) - Number(a.index === list.index) || a.index - b.index);
  if (same.length) return same[0];
  return groups.filter((g) => known(g) >= Math.max(2, g.items.length / 2)).sort((a, b) => known(b) - known(a))[0] ?? null;
}
