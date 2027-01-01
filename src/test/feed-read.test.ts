import { expect, it } from 'vitest';
import { pickList, readListPage } from '@/lib/notices/feed/page';
import { findNew, nextCheck } from '@/lib/notices/feed/compare';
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
  expect(look.groups[0].items[0]).toMatchObject({ title: '关于第9次放假安排的通知', url: 'https://www.school.edu.cn/info/1/9.htm' });
  expect(look.groups[0].items).toHaveLength(5);
  expect(look.groups).toHaveLength(1);

  // 每五条放一个 ul；一行一个表格；日期写在链接里；一行两个
  const split = readListPage(page(`<div class="box">${[[9, 8, 7], [6, 5, 4], [3, 2]].map((x) => `<ul class="l">${x.map((n) => row(n)).join('')}</ul>`).join('')}</div>`), URL_);
  expect(split.groups[0].items).toHaveLength(8);
  const tables = readListPage(page(`<td>${[3, 2, 1].map((n) => `<table><tr><td><img src="dot.gif"></td><td><a href="/a${n}.html">第${n}届运动会报名通知</a></td><td>[12-0${n}]</td></tr></table>`).join('')}</td>`), URL_);
  expect(titles(tables.groups[0].items)).toEqual(['第3届运动会报名通知', '第2届运动会报名通知', '第1届运动会报名通知']);
  const inside = readListPage(page(`<div>${[3, 2, 1].map((n) => `<a href="/a${n}.html"><em>12-0${n}</em><h3>第${n}届运动会报名通知</h3><p>点击查看</p></a>`).join('')}</div>`), URL_);
  expect(inside.groups[0].items[0].title).toBe('第3届运动会报名通知 点击查看');
  const grid = readListPage(page(`<div class="g">${[1, 3, 5].map((n) => `<div class="r"><div class="c"><a href="/p${n}">第${n}款新产品正式发布</a></div><div class="c"><a href="/p${n + 1}">第${n + 1}款新产品正式发布</a></div></div>`).join('')}</div>`), URL_);
  expect(grid.groups[0].items).toHaveLength(6);
});

it('首页上有几个写法一样的栏目：分开，并且记得住是哪一个', () => {
  const block = (name: string, from: number) => `<div class="col"><h3>${name}</h3><a href="/${name}/">更多</a><ul class="news">${[3, 2, 1].map((n) => `<li><a href="/${from + n}.htm">${name}里的第${from + n}篇文章</a></li>`).join('')}</ul></div>`;
  const look = readListPage(page(block('新闻', 10) + block('通知公告', 20)), 'https://www.school.edu.cn/');
  expect(look.groups).toHaveLength(2);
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
  const item = (n: number, at?: number) => ({ title: `${n}`, keys: [`${n}`], at });
  const list = { sorted: false, page: true };
  const of = (...x: number[]) => x.map((n) => item(n));
  const fresh = (...args: Parameters<typeof findNew>) => titles(findNew(...args).fresh);
  expect(fresh(of(6, 5, 4), ['5', '4', '3'], list)).toEqual(['6']);
  expect(fresh(of(5, 3, 2), ['5', '4', '3'], list)).toEqual([]);
  // 新的写在最后面的
  expect(fresh(of(3, 4, 5), ['3', '4'], list)).toEqual(['5']);
  const feed = { sorted: true, page: false };
  expect(fresh([item(5, 5), item(3, 3), item(2, 2)], ['5', '4', '3'], feed)).toEqual([]);
  // 只写到哪一天的，同一天的不能当成旧的
  expect(fresh([item(5, 5), item(6, 5)], ['5'], feed)).toEqual(['6']);
  expect(fresh(of(4, 5), ['3', '4'], { sorted: false, page: false })).toEqual(['5']);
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
  const bad = [fill('<div>'), fill('<a href="/x">'), fill('<a href=/x>一二三四五六</a>'), fill('<'), fill('</p>'), fill('<li><a href="/a">第一二三四五'), fill('&amp;'), `<a href="/${fill('x')}">一二三四五六</a>`, `<p ${fill('a=1 ')}>`, `<a>${fill('12-')}</a>`, `<a>${fill('2026')}`, fill('<!--'), `<a title="${fill('...')}">`, Array.from({ length: 30_000 }, (_, i) => `<a href="/${i}">一二三四五${i}</a>`).join(''), `${'<div class="a b c d e f">'.repeat(290)}${Array.from({ length: 3000 }, (_, i) => `<p><b><a href="/${i}">一二三四五${i}</a></b></p>`).join('')}`, `<a>${fill(' ')}x</a>`];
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
