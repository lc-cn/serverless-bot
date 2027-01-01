import { expect, it } from 'vitest';
import { bestOf, pickList, readListPage } from '@/lib/notices/feed/page';
import { findNew, nextCheck, remember } from '@/lib/notices/feed/compare';
import { parseFeed } from '@/lib/notices/feed/rss';

/** 从网站的内容里取出文章：更新列表的各种写法、中文网站常见的列表，以及故意写坏的内容 */

const URL_ = 'https://www.school.edu.cn/tzgg/index.htm';
const rss = (items: string, head = '<title>学校</title><link>https://a.test/</link>') => `<?xml version="1.0"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>${head}<atom:link href="https://a.test/feed" rel="self"/>${items}</channel></rss>`;
const titles = (x: { title: string }[]) => x.map((i) => i.title);
const row = (n: number, cls = '') => `<li id="line_u9_${n}" class="${cls}"><span class="date">2026-12-${String(n % 28 || 1).padStart(2, '0')}</span><a href="../info/1/${n}.htm" title="关于第${n}次放假安排的通知">关于第${n}次放假安…</a></li>`;
const page = (body: string, head = '') => `<!DOCTYPE html><html><head><title>通知公告-某大学</title>${head}</head><body>
<div class="nav"><ul>${['学校概况介绍', '机构设置一览', '人才培养方案', '科学研究成果'].map((x, i) => `<li><a href="/n${i}.htm">${x}</a></li>`).join('')}</ul></div>${body}
<div class="footer"><ul>${['教育部网站', '省教育厅网站', '招生考试信息网'].map((x, i) => `<li><a href="https://f${i}.gov.cn">${x}</a></li>`).join('')}</ul></div></body></html>`;

it('RSS、Atom、RSS 1.0 都读得懂，相对网址补全，图片里的标题不算', () => {
  const a = parseFeed(rss('<item><title><![CDATA[放假 <b>通知</b> A&amp;B]]></title><link>/a</link><guid isPermaLink="false">1</guid><media:content><media:title>图片</media:title><title>图片</title></media:content></item><item><description>&lt;p&gt;没有标题&lt;/p&gt;</description><guid>https://a.test/b</guid></item>'), URL_)!;
  expect(a.name).toBe('学校');
  expect(a.items.map(({ title, url }) => ({ title, url }))).toEqual([{ title: '放假 通知 A&B', url: 'https://a.test/a' }, { title: '没有标题', url: 'https://a.test/b' }]);
  const b = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Release notes</title><entry><id>t:1</id><updated>2026-12-01T00:00:00Z</updated><link rel="enclosure" href="/x.zip"/><link rel="alternate" href="/v1"/><title>v1</title><author><title>nobody</title></author></entry><entry><id>t:2</id><updated>2026-12-02T00:00:00Z</updated><link href="/v2"/><title type="xhtml"><div>v2 <i>beta</i></div></title></entry></feed>', 'https://github.com/o/r/releases.atom')!;
  expect(b.items.map(({ title, url }) => `${title} ${url}`)).toEqual(['v2 beta https://github.com/v2', 'v1 https://github.com/v1']);
  const c = parseFeed('<rdf:RDF><channel><title>站</title></channel><item><title>一</title><link>https://a.test/1</link></item></rdf:RDF>', URL_)!;
  expect(titles(c.items)).toEqual(['一']);
  expect(parseFeed(page(''), URL_)).toBeNull();
  // 没读完的，最后一条只有一半，不要
  expect(titles(parseFeed(rss('<item><title>完整</title></item><item><title>只有一').replace('</channel></rss>', ''), URL_, true)!.items)).toEqual(['完整']);
  expect(parseFeed('<feed><title>x</title><entry><title>危险</title><link href="javascript:alert(1)"/></entry></feed>', URL_)!.items[0].url).toBeUndefined();
});

it('认出中文网站的文章列表，菜单和友情链接不算，标题用完整的', () => {
  const look = readListPage(page(`<ul class="list">${[9, 8, 7, 6, 5].map((n) => row(n, n % 2 ? 'odd' : 'even')).join('')}</ul>`), URL_);
  expect(bestOf(look.groups, 5)[0].items[0]).toMatchObject({ title: '关于第9次放假安排的通知', url: 'https://www.school.edu.cn/info/1/9.htm' });
  expect(bestOf(look.groups, 5)[0].items).toHaveLength(5);
  expect(bestOf(look.groups, 5)).toHaveLength(1);

  // 每五条放一个 ul；一行一个表格；日期写在链接里；一行两个
  const split = readListPage(page(`<div class="box">${[[9, 8, 7], [6, 5, 4], [3, 2]].map((x) => `<ul class="l">${x.map((n) => row(n)).join('')}</ul>`).join('')}</div>`), URL_);
  expect(bestOf(split.groups, 5)[0].items).toHaveLength(8);
  const tables = readListPage(page(`<td>${[3, 2, 1].map((n) => `<table><tr><td><img src="dot.gif"></td><td><a href="/a${n}.html">第${n}届运动会报名通知</a></td><td>[12-0${n}]</td></tr></table>`).join('')}</td>`), URL_);
  expect(titles(bestOf(tables.groups, 5)[0].items)).toEqual(['第3届运动会报名通知', '第2届运动会报名通知', '第1届运动会报名通知']);
  const inside = readListPage(page(`<div>${[3, 2, 1].map((n) => `<a href="/a${n}.html"><em>12-0${n}</em><h3>第${n}届运动会报名通知</h3><p>点击查看</p></a>`).join('')}</div>`), URL_);
  expect(bestOf(inside.groups, 5)[0].items[0].title).toBe('第3届运动会报名通知');
  const grid = readListPage(page(`<div class="g">${[1, 3, 5].map((n) => `<div class="r"><div class="c"><a href="/p${n}">第${n}款新产品正式发布</a></div><div class="c"><a href="/p${n + 1}">第${n + 1}款新产品正式发布</a></div></div>`).join('')}</div>`), URL_);
  expect(bestOf(grid.groups, 5)[0].items).toHaveLength(6);
});

it('首页上有几个写法一样的栏目：分开，并且记得住是哪一个', () => {
  const block = (name: string, from: number) => `<div class="col"><h3>${name}</h3><a href="/${name}/">更多</a><ul class="news">${[3, 2, 1].map((n) => `<li><a href="/${from + n}.htm">${name}里的第${from + n}篇文章</a></li>`).join('')}</ul></div>`;
  const look = readListPage(page(block('新闻', 10) + block('通知公告', 20)), 'https://www.school.edu.cn/');
  expect(bestOf(look.groups, 5)).toHaveLength(2);
  expect(look.suggest).toEqual([]);
  const second = look.groups.find((g) => g.items[0].title.startsWith('通知'))!;
  expect(pickList(look.groups, second, null)!.items[0].title).toContain('通知公告');
  // 前面多了一个栏目，位置变了，靠见过的认出来；容器换了名字也一样
  const seen = new Set(second.items.flatMap((x) => x.keys));
  const moved = readListPage(page(block('讲座', 30) + block('新闻', 10) + block('通知公告', 20)).replaceAll('"news"', '"news-v2"'), 'https://www.school.edu.cn/');
  expect(pickList(moved.groups, second, seen)!.items[0].title).toContain('通知公告');
  expect(pickList(readListPage(page(block('别的', 90)).replaceAll('"news"', '"x"'), URL_).groups, second, seen)).toBeNull();
});

it('只有短链接的首页，推荐像通知公告的那几页；自带更新列表的认出来，评论的不要', () => {
  const look = readListPage(page('<a href="/tzgg/">通知公告</a><a href="/xw/">学校新闻</a><a href="/about">关于</a>', '<link rel="alternate" type="application/rss+xml" title="评论" href="/comments/feed"><link rel="alternate" type="application/rss+xml" href="/feed">'), 'https://www.school.edu.cn/');
  expect(look.suggest.map((x) => x.title)).toEqual(['通知公告', '学校新闻']);
  expect(look.feeds).toEqual(['https://www.school.edu.cn/feed']);
});

it('新出现的才算；删掉一条后从下一页补上来的旧文章不算', () => {
  const item = (n: number | string, at?: number) => ({ title: `${n}`, url: `https://a.test/${n}.htm`, keys: [`${n}`], at });
  const of = (...x: (number | string)[]) => x.map((n) => item(n));
  const walk = (...pages: (number | string)[][]) => {
    let seen = remember(of(...pages[0]), []);
    return pages.slice(1).map((x) => {
      const fresh = titles(findNew(of(...x), seen, false).fresh);
      seen = remember(of(...x), seen);
      return fresh.join();
    });
  };
  expect(walk([5, 4, 3], [6, 5, 4], [6, 4, 3], [6, 4, 3, 2])).toEqual(['6', '', '2']);
  expect(walk([5, 4, 3], [5, 3, 2])).toEqual(['']);
  // 新的写在最后面的，删过一条也一样
  expect(walk([1, 2, 3, 4], [1, 3, 4], [1, 3, 4, 5], [1, 3, 4, 5, 6], [3, 4, 5, 6, 7])).toEqual(['', '5', '6', '7']);
  // 有置顶，中间一批全是新的
  expect(walk(['p1', 'p2', 6, 5, 4, 3, 2, 1], ['p1', 'p2', 12, 11, 10, 9, 8, 7])).toEqual(['12,11,10,9,8,7']);
  // 没有编号也没有时间，新的写在后面、旧的被挤掉
  expect(walk(['a', 'b', 'c'], ['b', 'c', 'd'], ['c', 'd', 'e'])).toEqual(['d', 'e']);
  // 大多是置顶，剩下两条全换了
  expect(walk(['p1', 'p2', 'p3', 2, 1], ['p1', 'p2', 'p3', 4, 3])).toEqual(['4,3']);
  expect(walk([5, 4, 3], [4, 3, 2])).toEqual(['']);
  const dated = (items: [number, number][], seen: string[]) => titles(findNew(items.map(([n, at]) => item(n, at)), seen, true, 100 * 86_400_000).fresh);
  expect(dated([[5, 5], [3, 3], [2, 2]], ['5', '4', '3'])).toEqual([]);
  // 只写到哪一天的，同一天的不能当成旧的
  expect(dated([[5, 5], [6, 5]], ['5'])).toEqual(['6']);
  // 全都不认得：很久以前的不算
  expect(dated([[9, 99 * 86_400_000], [8, 5]], ['1'])).toEqual(['9']);
});

it('更新列表换成 https 或新域名不算新的；每条写同一个网址的也认得出；没写时间的长列表两头都看', () => {
  const read = (x: string) => parseFeed(rss(x), URL_)!.items;
  const post = (base: string, n: number) => `<item><title>第${n}篇</title><link>${base}/${n}</link><guid>${base}/${n}</guid><pubDate>Fri, 01 Jan 2027 0${n}:00:00 GMT</pubDate></item>`;
  const seen = remember(read(post('http://a.test', 1) + post('http://a.test', 2)), []);
  for (const base of ['https://www.a.test', 'https://new.test']) expect(findNew(read(post(base, 1) + post(base, 2)), seen, true).fresh).toEqual([]);
  const log = (...x: string[]) => read(x.map((v) => `<item><title>${v}</title><link>https://a.test/changelog</link></item>`).join(''));
  expect(titles(findNew(log('v2', 'v1'), remember(log('v1'), []), false).fresh)).toEqual(['v2']);
  expect(titles(findNew(log('v3', 'v2', 'v1'), remember(log('v2', 'v1'), []), false).fresh)).toEqual(['v3']);
  const anchors = (...n: number[]) => read(n.map((x) => `<item><title>Bug fixes</title><link>https://a.test/log#${x}</link></item>`).join(''));
  expect(findNew(anchors(3, 2, 1), remember(anchors(2, 1), []), false).fresh.map((x) => x.url)).toEqual(['https://a.test/log#3']);
  const long = (n: number) => read(Array.from({ length: n }, (_, i) => `<item><title>第${i}篇</title><link>https://a.test/${i}</link></item>`).join(''));
  expect(titles(findNew(long(301), remember(long(300), []), false).fresh)).toContain('第300篇');
  expect(titles(findNew(long(901), remember(long(900), []), false).fresh)).toEqual(['第900篇']);
});

it('短标题、套了红字的置顶、大汉的列表都在；分类和摘要不算标题；别的列表不影响选好的', () => {
  const li = (n: number, title: string) => `<li><a href="/c/1">[计算机学院]</a><a href="/i/${n}.htm">${title}</a></li>`;
  const look = readListPage(page(`<ul class="l"><li><font color="red"><b><a href="/i/9.htm">关于元旦放假安排的通知</a></b></font></li>${li(8, '停水通知')}${li(7, '关于举办运动会的通知')}${li(6, '关于图书馆闭馆的通知')}<li><a href="/more">更多</a></li></ul>`), URL_);
  expect(titles(bestOf(look.groups, 5)[0].items)).toEqual(['关于元旦放假安排的通知', '停水通知', '关于举办运动会的通知', '关于图书馆闭馆的通知']);
  expect(look.suggest).toEqual([]);
  const cells = (n: number, a: string, b: string) => `<tr><td><a href="/a${n}">${a}</a></td><td><a href="/b${n}">${b}</a></td></tr>`;
  const table = readListPage(page(`<table>${cells(1, '停水通知', '关于举办运动会的通知')}${cells(2, '关于图书馆闭馆的通知', '放假通知')}${cells(3, '关于开展消防演练的通知', '关于评选优秀教师的通知')}</table>`), URL_);
  expect(bestOf(table.groups, 5)[0].items).toHaveLength(6);
  const labelled = readListPage(page(`<ul>${['停水通知', '关于举办运动会的通知', '关于图书馆闭馆的通知', '关于评选优秀教师的通知'].map((x, i) => `<li>[<a href="/d${i}">后勤保障处办公室</a>] <a href="/i/${i}">${x}</a></li>`).join('')}</ul>`), URL_);
  expect(titles(bestOf(labelled.groups, 5)[0].items)).toEqual(['停水通知', '关于举办运动会的通知', '关于图书馆闭馆的通知', '关于评选优秀教师的通知']);
  const hanweb = readListPage(page(`<div id="list"><script type="text/xml"><datastore><nextgroup><![CDATA[<a href="/n"></a>]]></nextgroup><recordset>${[3, 2, 1].map((n) => `<record><![CDATA[<li><a href="/art/${n}.html" title="关于第${n}批项目公示的公告">关于第${n}批…</a><span>2026-12-0${n}</span></li>]]></record>`).join('')}</recordset></datastore></script></div>`), URL_);
  expect(titles(bestOf(hanweb.groups, 5)[0].items)).toEqual([3, 2, 1].map((n) => `关于第${n}批项目公示的公告`));
  const wide = Array.from({ length: 20 }, (_, i) => `<li><a href="/i/${i}.htm">第${i}篇写得很长的文章</a></li>`).join('');
  const few = `<ol>${[0, 1, 2, 3].map((i) => `<li><a href="/i/${i}.htm">第${i}篇写得很长的文章</a></li>`).join('')}</ol>`;
  const both = readListPage(page(`<ul>${wide}</ul>${few}`), URL_);
  expect(bestOf(both.groups, 5)).toHaveLength(1);
  const own = both.groups.find((g) => g.items.length === 4)!;
  expect(pickList(both.groups, own, null)).toBe(own);
});

it('同一个网址一起查，下一次总在以后', () => {
  for (const now of [0, 1_234_567, Date.parse('2027-01-01')]) {
    const next = nextCheck('https://a.test/', 1_800_000, now);
    expect(next).toBeGreaterThan(now);
    expect(next - now).toBeLessThanOrEqual(1_800_000);
    expect(nextCheck('https://a.test/', 1_800_000, next - 1)).toBe(next);
  }
});

it('故意写坏的内容不会让服务器一直忙，也不展开自定义的实体', () => {
  const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;"><!ENTITY c SYSTEM "file:///etc/passwd">]>${rss('<item><title>&b;&c;</title><link>https://a.test/1</link></item>').slice(21)}`;
  expect(parseFeed(bomb, URL_)!.items[0].title).not.toMatch(/aaaa|root:/);
  const size = 1024 * 1024;
  const fill = (x: string) => x.repeat(Math.floor(size / x.length));
  const bad = [fill('<div>'), fill('<a href="/x">'), fill('<a href=/x>一二三四五六</a>'), fill('<'), fill('</p>'), fill('<li><a href="/a">第一二三四五'), fill('&amp;'), `<a href="/${fill('x')}">一二三四五六</a>`, `<p ${fill('a=1 ')}>`, `<a>${fill('12-')}</a>`, `<a>${fill('2026')}`, fill('<!--'), `<a title="${fill('...')}">`, Array.from({ length: 30_000 }, (_, i) => `<a href="/${i}">一二三四五${i}</a>`).join(''), `${'<div class="a b c d e f">'.repeat(290)}${Array.from({ length: 3000 }, (_, i) => `<p><b><a href="/${i}">一二三四五${i}</a></b></p>`).join('')}`, `<a>${fill(' ')}x</a>`, `<div class="${'c'.repeat(800_000)}">${'<div><ul><li><a href="/1">一二三四五六</a></li><li><a href="/2">一二三四五七</a></li><li><a href="/3">一二三四五八</a></li></ul></div>'.repeat(1500)}`, `<${'t'.repeat(900_000)}><p><a href="/1">一二三四五六</a>`, `<ul>${Array.from({ length: 20_000 }, (_, i) => `<a href="/${i}">一二三四五${i}</a>`).join('')}`];
  for (const body of bad)
    for (const [i, read] of [() => readListPage(body, URL_), () => parseFeed(`<rss><channel><item><title>${body}`, URL_), () => parseFeed(`<rss><channel><item><title><![CDATA[${body}]]></title></item></channel></rss>`, URL_)].entries()) {
      const from = performance.now();
      try {
        read();
      } catch (e) {
        expect(String(e)).toContain('too deep');
      }
      expect(performance.now() - from, `${i} ${body.slice(0, 40)}`).toBeLessThan(2000);
    }
});
