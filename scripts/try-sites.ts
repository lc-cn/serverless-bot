// 拿真实的中文网站试认文章列表：从首页找到“通知公告”那一页，打印认出来的标题，由人判断对不对。
// 只读网页，不写文件，不碰数据库。打包：esbuild scripts/try-sites.ts --bundle --platform=node --format=esm --outfile=try-sites.mjs
import { bestOf, readListPage } from '../src/lib/notices/feed/page';
import { parseFeed } from '../src/lib/notices/feed/rss';
const SITES = ['https://www.tsinghua.edu.cn/','https://www.pku.edu.cn/','https://www.fudan.edu.cn/','https://www.sjtu.edu.cn/','https://www.zju.edu.cn/','https://www.nju.edu.cn/','https://www.whu.edu.cn/','https://www.hust.edu.cn/','https://www.scu.edu.cn/','https://www.sdu.edu.cn/','https://www.xmu.edu.cn/','https://www.csu.edu.cn/',
'https://www.gov.cn/','https://www.moe.gov.cn/','https://www.mohrss.gov.cn/','https://www.beijing.gov.cn/','https://www.shanghai.gov.cn/','https://www.gd.gov.cn/','https://www.zj.gov.cn/','https://www.jiangsu.gov.cn/','https://www.sc.gov.cn/','https://www.hangzhou.gov.cn/',
'https://www.byd.com/cn','https://www.hikvision.com/cn/','https://www.gree.com/','https://www.midea.com.cn/','https://www.sany.com.cn/','https://www.haier.com/','https://www.sinopec.com/','https://www.crrcgc.cc/'];
const get = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; serverless-bot feed reader)', Accept: 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const b = new Uint8Array(await r.arrayBuffer()).subarray(0, 1024 * 1024);
  const head = new TextDecoder('latin1').decode(b.subarray(0, 2048));
  const cs = /charset\s*=\s*["']?([\w-]+)/i.exec(r.headers.get('content-type') ?? '')?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  return { status: r.status, url: r.url, text: new TextDecoder(cs).decode(b) };
};
const look = async (url: string) => {
  const s = await get(url); if (s.status !== 200) return { url, status: s.status };
  if (parseFeed(s.text, s.url)) return { url, feed: true };
  const p = readListPage(s.text, s.url);
  return { url: s.url, title: p.title, bytes: s.text.length, feeds: p.feeds, suggest: p.suggest, lists: bestOf(p.groups, 3).map((g) => ({ count: g.items.length, titles: g.items.slice(0, 5).map((x) => x.title) })) };
};
const out: unknown[] = [];
for (const site of SITES) { const row: Record<string, unknown> = { site }; try { const home = await look(site); row.home = home; const next = home.suggest?.find((x) => /通知|公告|公示/.test(x.title)) ?? home.suggest?.[0]; if (next) { await new Promise((r) => setTimeout(r, 1000)); row.via = next.title; row.list = await look(next.url); } } catch (e) { row.error = String((e as Error).cause ?? e).slice(0, 150); } out.push(row); }
console.log(JSON.stringify(out, null, 1));
