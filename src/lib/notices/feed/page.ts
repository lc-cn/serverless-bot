import { absolute, digest, sameAddress, scan, tidy, type Found } from './scan';

/** 从网页上认出文章列表：同一个容器里，一行行写法一样的“链接加标题”是一组 */

type Node = { n: number; tag: string; id: string; cls: string; parent: Node | null; /** 里面写着日期 */ date?: boolean; hidden?: boolean; /** 算过的位置 */ place?: string };
type Link = { node: Node; url: string; title: string; weight: number; /** 写在括号里的是分类，不是标题 */ label: boolean };

const MAX_LINKS = 3000;
const MAX_TITLE = 200;
/** 见过的最多记 500 个，一页要放得下 */
const MAX_ITEMS = 300;
/** 往上看几层找容器。老网站一行就是一个表格 */
const LEVELS = 8;
const MIN_ROWS = 3;
/** 标题至少多长：一个汉字算 1，字母算 0.4 */
const MIN_WEIGHT = 5;
/** 认出是列表以后，里面“停水通知”这样短的也要 */
const MIN_SHORT = 2;
/** 名字故意写得很长的，只看前面 */
const MAX_NAME = 120;
const BUTTON = /^(?:查看|阅读|了解)?(?:更多|全文|详情|详细)|^(?:首页|尾页|末页|上一?页|下一?页|返回.{0,4}|more|next|prev(?:ious)?|read more)\W*$/i;
/** 只管样子的标签：置顶的常常多套一层红字 */
const STYLE = /^(?:font|b|strong|span|em|i|u)$/;
/** 分类：[计算机学院] */
const LABEL = /^[\[【(（][^\]】)）]*[\]】)）]$/;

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

type Page = { title: string; links: Link[]; feeds: string[]; short: { title: string; url: string }[] };

function readLinks(source: string, address: string): Page {
  const root: Node = { n: 0, tag: '', id: '', cls: '', parent: null };
  let count = 0;
  let base = address;
  let node = root;
  let pageTitle = '';
  let anchor: { node: Node; href?: string; hint: string; text: string; heading: string; label: boolean } | null = null;
  /** 最近读到的文字的最后一个字 */
  let before = '';
  /** 大汉的网站把列表写在一段 XML 里，由脚本显示出来 */
  let island: string | null = null;
  let inIsland = false;
  const links: Link[] = [];
  const short: Page['short'] = [];
  const feeds: string[] = [];

  const finish = () => {
    if (!anchor) return;
    const { href, hint, text, heading, label, node: at } = anchor;
    anchor = null;
    const url = absolute(href, base);
    if (!url) return;
    const clean = (x: string) => tidy(x).replace(AROUND, '').replace(/^[·•>»◆■□▪●\-\s]+/, '');
    let shown = clean(text);
    // 整张卡片是一个链接的，只要里面的标题，不要摘要
    if (weightOf(heading) >= MIN_SHORT) shown = clean(heading);
    else if (!shown || (HIDES_REST.test(shown) && hint.length > shown.length) || (weightOf(hint) >= MIN_WEIGHT && shown.includes(hint))) shown = hint || shown;
    const title = shown.slice(0, MAX_TITLE);
    const weight = weightOf(title);
    if (title && weight < MIN_WEIGHT && short.length < MAX_LINKS) short.push({ title, url });
    if (weight >= MIN_SHORT && !BUTTON.test(title) && links.length < MAX_LINKS && sameAddress(url) !== sameAddress(address)) links.push({ node: at, url, title, weight, label: label || LABEL.test(title) });
  };

  const handlers: Parameters<typeof scan>[2] = {
    open(tag, attribs) {
      node = { n: ++count, tag: tag.slice(0, MAX_NAME), id: (attribs.id ?? '').slice(0, MAX_NAME), cls: tidy((attribs.class ?? '').slice(0, MAX_NAME)), parent: node, hidden: /display\s*:\s*none/i.test((attribs.style ?? '').slice(0, 500)) };
      if (tag === 'script' && !inIsland && /^text\/xml$/i.test(attribs.type ?? '')) island = '';
      if (tag === 'base' && attribs.href) base = absolute(attribs.href, address) ?? base;
      else if (tag === 'link' && /\balternate\b/i.test(attribs.rel ?? '') && /^application\/(?:rss|atom|rdf)\+xml/i.test(attribs.type ?? '')) {
        const url = absolute(attribs.href, base);
        // 评论的更新不是文章
        if (url && feeds.length < 10 && !/comments?\b|评论/i.test(`${url} ${attribs.title ?? ''}`)) feeds.push(url);
      } else if (tag === 'a') {
        finish();
        anchor = { node, href: attribs.href, hint: tidy(attribs.title ?? ''), text: '', heading: '', label: /[\[【]/.test(before) };
      } else if (anchor) {
        if (tag === 'img') anchor.hint ||= tidy(attribs.alt ?? '');
        else if (BLOCK.test(tag)) anchor.text += ' ';
      }
    },
    close() {
      if (island !== null && node.tag === 'script') {
        const body = island.replace(/<!\[CDATA\[|\]\]>/g, '');
        island = null;
        inIsland = true;
        scan(body, false, handlers);
        inIsland = false;
      }
      if (node === anchor?.node) finish();
      else if (anchor && BLOCK.test(node.tag)) anchor.text += ' ';
      node = node.parent ?? root;
    },
    text(text) {
      if (island !== null) return void (island += text);
      if (node.tag === 'title' && pageTitle.length < MAX_TITLE) pageTitle += text;
      if (SILENT.test(node.tag) || !text.trim()) {
        if (anchor && !SILENT.test(node.tag)) anchor.text += ' ';
        return;
      }
      const piece = text.trim().slice(0, 1000);
      before = text.trim().slice(-1);
      if (DATE.test(piece)) for (let up: Node | null = node, i = 0; up && i < LEVELS && !up.date; up = up.parent, i++) up.date = true;
      // 日期单独写在一个标签里的，不算标题
      if (!anchor || anchor.text.length >= 1000 || ONLY_DATE.test(piece)) return;
      anchor.text += text.slice(0, 1000);
      for (let up: Node | null = node; up && up !== anchor.node; up = up.parent)
        if (/^h\d$/.test(up.tag) || /(?:^|[-_ ])(?:title|tit|bt)(?:$|[-_ ])/i.test(up.cls)) {
          anchor.heading += text.slice(0, 1000);
          break;
        }
    },
  };
  scan(source, false, handlers);
  finish();
  return { title: tidy(pageTitle), links, feeds, short };
}

export type Group = { key: string; /** 位置一样的里面排第几 */ index: number; items: Found[]; score: number; /** 菜单、页脚这些 */ chrome: boolean };

/** 容器在网页里的位置。编号里常常有会变的数字，不用 */
function placeOf(node: Node): string {
  if (!node.parent) return '';
  // 套得不深（scan 里有上限），每个只算一次
  return (node.place ??= digest(`${placeOf(node.parent)}>${node.tag}${/^[a-z_-]+$/i.test(node.id) ? `#${node.id}` : ''}.${node.cls}`));
}

function inChrome(node: Node): boolean {
  for (let up: Node | null = node; up; up = up.parent) if (/^(?:nav|footer)$/.test(up.tag) || CHROME.test(up.cls) || CHROME.test(up.id)) return true;
  return false;
}

type Step = { box: Node; row: Node; rel: string; /** 并排的几个同样的容器算一个：有的网站每五条放一个 ul */ same: string };
function* stepsOf(link: Link): Generator<Step> {
  const above = (node: Node) => {
    let up = node.parent;
    while (up && STYLE.test(up.tag)) up = up.parent;
    return up;
  };
  let row = link.node;
  let rel = 'a';
  for (let i = 0; i < LEVELS; i++) {
    const box = above(row);
    if (!box) return;
    yield { box, row, rel, same: `${box.parent?.n ?? -1}|${box.tag}|${box.cls}|${box.hidden ? 'hidden' : ''}|${rel}` };
    rel = `${box.tag}>${rel}`;
    row = box;
  }
}

function groupsOf(links: Link[], host: string): Group[] {
  // 先数每个容器里写法一样的有几行，够多的才算列表
  const rows = new Map<string, Set<number>>();
  const lists = new Set<string>();
  for (const link of links.filter((x) => x.weight >= MIN_WEIGHT))
    for (const { box, row, rel, same } of stepsOf(link)) {
      const key = `${box.n}|${rel}`;
      const seen = rows.get(key) ?? new Set();
      rows.set(key, seen.add(row.n));
      if (seen.size >= MIN_ROWS) lists.add(same);
    }
  // 每个链接归到离它最近的那个列表
  const groups = new Map<string, { box: Node; rel: string; rows: Map<number, Link[]>; dated: number }>();
  for (const link of links)
    for (const { box, row, rel, same } of stepsOf(link)) {
      if (!lists.has(same)) continue;
      const group = groups.get(same) ?? { box, rel, rows: new Map<number, Link[]>(), dated: 0 };
      groups.set(same, group);
      // 一行几个格子的，每个格子里各有一篇
      let cell = link.node;
      while (cell !== row && cell.tag !== 'td') cell = cell.parent!;
      group.rows.set(cell.n, [...(group.rows.get(cell.n) ?? []), link]);
      if (row.date) group.dated++;
      break;
    }

  const places = new Map<string, number>();
  const found: Group[] = [];
  for (const { box, rel, rows: lines, dated } of groups.values()) {
    // 一行里除了标题还有分类、“查看”这些链接的，只要标题
    const all = [...lines.values()];
    const named = all.some((line) => line.some((x) => !x.label));
    const own = all.filter((line) => !named || line.some((x) => !x.label)).flatMap((line) => {
      const posts = line.filter((x) => !x.label);
      const titles = posts.filter((x) => x.weight >= MIN_WEIGHT);
      return titles.length ? titles : (posts.length ? posts : line).slice(0, 1);
    });
    const key = digest(`${placeOf(box)}|${rel}`);
    const index = places.get(key) ?? 0;
    places.set(key, index + 1);
    const items = new Map<string, Found>();
    for (const { url, title } of own) {
      const id = digest(sameAddress(url));
      if (!items.has(id)) items.set(id, { title, url, keys: [id] });
    }
    if (items.size < MIN_ROWS) continue;
    const length = own.reduce((sum, x) => sum + Math.min(30, x.weight), 0) / own.length;
    const away = own.filter((x) => new URL(x.url).host.replace(/^www\./, '').split('.').slice(-2).join('.') !== host).length / own.length;
    found.push({ key, index, items: [...items.values()].slice(0, MAX_ITEMS), score: Math.min(20, items.size) + 15 * (dated / own.length) + length - 15 * away, chrome: inChrome(box) });
  }
  return found;
}

/** 给主人选的：像文章的排前面 */
export function bestOf(groups: readonly Group[], max: number): Group[] {
  // 菜单只在没有别的时候才算
  const body = groups.filter((x) => !x.chrome);
  const ranked = (body.length ? body : [...groups]).sort((a, b) => b.score - a.score);
  // 图片、标题各有一个链接的，同一批网址只留一组
  const kept: Group[] = [];
  for (const group of ranked) {
    if (kept.length >= max) break;
    const urls = new Set(group.items.map((x) => x.keys[0]));
    if (!kept.some((k) => k.items.filter((x) => urls.has(x.keys[0])).length > urls.size * 0.7)) kept.push(group);
  }
  return kept;
}

const NEWS = /通知|公告|新闻|动态|资讯|公示|要闻|news|announcement|blog|updates/i;

export type PageLook = { title: string; feeds: string[]; groups: Group[]; suggest: { title: string; url: string }[] };

/** lists 是 false 时只找自带的更新列表 */
export function readListPage(source: string, address: string, lists = true): PageLook {
  const { title, links, feeds, short } = readLinks(source, address);
  const host = new URL(address).host.replace(/^www\./, '').split('.').slice(-2).join('.');
  const suggest = new Map<string, { title: string; url: string }>();
  const groups = lists ? groupsOf(links, host) : [];
  const posts = new Set(groups.filter((g) => !g.chrome).flatMap((g) => g.items.map((x) => x.url)));
  for (const x of short) if (!posts.has(x.url) && NEWS.test(x.title) && sameAddress(x.url) !== sameAddress(address) && suggest.size < 6) suggest.set(sameAddress(x.url), suggest.get(sameAddress(x.url)) ?? x);
  return { title, feeds: [...new Set(feeds)], groups, suggest: [...suggest.values()] };
}

/** 找回主人选的那一组。网页改了一点、位置对不上时，看哪一组里大多是见过的 */
export function pickList(groups: readonly Group[], list: { key: string; index: number }, seen: ReadonlySet<string> | null): Group | null {
  const known = (g: Group) => (seen ? g.items.filter((x) => x.keys.some((k) => seen.has(k))).length : 0);
  const same = groups.filter((g) => g.key === list.key).sort((a, b) => known(b) - known(a) || Number(b.index === list.index) - Number(a.index === list.index) || a.index - b.index);
  if (same.length) return same[0];
  return groups.filter((g) => known(g) >= Math.max(2, g.items.length / 2)).sort((a, b) => known(b) - known(a))[0] ?? null;
}
