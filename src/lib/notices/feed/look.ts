import { LISTS_READY, type FeedChoice, type FeedConfig, type FeedPreview } from './config';
import { parseFeed } from './rss';
import { ReadError, readSite, type Site } from './read';
import { bestOf, pickList, readListPage } from './page';
import { TooDeepError, type Found } from './scan';

/** 看一个网址里有什么：主人填网址时用来预览，之后定时来查也用它 */

const MAX_TRIES = 3;
const MAX_LISTS = 5;
const SHOWN = 5;
/** 连着试几个更新列表，一共最多等这么久 */
const LOOK_MS = 20_000;

/** GitHub 的公开仓库换成它的版本更新列表 */
function githubReleases(address: string): { feed: string; name: string } | null {
  const url = new URL(address);
  if (!/^(?:www\.)?github\.com$/i.test(url.hostname) || /\.atom$/.test(url.pathname)) return null;
  const [owner, repo] = url.pathname.split('/').filter(Boolean);
  if (!repo || /^(?:topics|orgs|features|sponsors|marketplace|collections|settings|users|apps|search|login|about)$/i.test(owner)) return null;
  const name = repo.replace(/\.git$/, '');
  return { feed: `https://github.com/${owner}/${name}/releases.atom`, name };
}

/** 内容太怪的说读不懂 */
function understand<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw e instanceof TooDeepError ? new ReadError('odd') : e;
  }
}
const feedOf = (site: Site) => understand(() => parseFeed(site.text, site.url, site.cut));

const choice = (config: Omit<FeedConfig, 'at' | 'sample'>, items: Found[]): FeedChoice => ({
  config: { ...config, at: Date.now(), ...(items[0] ? { sample: sampleFrom(items[0]) } : {}) },
  items: items.slice(0, SHOWN).map(({ title, url }) => ({ title, url })),
  count: items.length,
});
const sampleFrom = ({ title, url }: Found) => ({ title, ...(url && url.length <= 500 ? { url } : {}) });

/** none 这一页没有能看的；needFeed 只支持自带更新列表的网站，这个没有 */
export type LookProblem = 'none' | 'needFeed';
export class LookError extends Error {
  constructor(
    readonly problem: LookProblem,
    readonly suggest: FeedPreview['suggest'] = [],
  ) {
    super(problem);
  }
}

/** 主人填了一个网址。读不到时抛出 ReadError，没有能用的抛出 LookError */
export async function lookAt(input: string, looker: string, signal = AbortSignal.timeout(LOOK_MS)): Promise<Omit<FeedPreview, 'everyMinutes'>> {
  const options = { looker, signal };
  const typed = input.trim();
  // 常有人只写 www.example.com
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(typed))
    return lookAt(`https://${typed}`, looker, signal).catch((e) => {
      if (e instanceof ReadError && e.problem === 'down' && !e.status) return lookAt(`http://${typed}`, looker, signal);
      throw e;
    });
  const url = URL.canParse(typed) ? new URL(typed).href : '';
  if (!url || url.length > 500) throw new ReadError('bad');
  const github = githubReleases(url);
  const site = (await readSite(github?.feed ?? url, options))!;
  const direct = feedOf(site);
  if (direct) return { name: github?.name ?? direct.name, feed: choice({ url, source: github?.feed ?? url }, direct.items) };
  if (site.cut) throw new ReadError('tooBig');

  const page = understand(() => readListPage(site.text, site.url, LISTS_READY));
  for (const source of page.feeds.slice(0, MAX_TRIES)) {
    if (source.length > 500) continue;
    const feed = await readSite(source, options).then((x) => x && feedOf(x), () => null);
    // 有的网站留着一个空的，没有在用
    if (feed?.items.length) return { name: feed.name || page.title, feed: choice({ url, source }, feed.items) };
  }
  if (!LISTS_READY) throw new LookError('needFeed');
  const lists = bestOf(page.groups, MAX_LISTS).map((g) => choice({ url, source: url, list: { key: g.key, index: g.index } }, g.items));
  if (!lists.length) throw new LookError('none', page.suggest);
  return { name: page.title, lists, home: /^\/(?:(?:index|default|home)\.\w+)?$/i.test(new URL(site.url).pathname), suggest: page.suggest };
}

/** lost 原来那组文章找不到了 */
export class LostError extends Error {}

/** sorted：按时间从新到旧排好了 */
export type Read = { items: Found[]; sorted: boolean };
/** 从读回来的内容里取出主人要的那些 */
export function itemsOf(config: FeedConfig, site: Site, seen: ReadonlySet<string> | null): Read {
  if (!config.list) {
    const feed = feedOf(site);
    if (!feed) throw new LostError();
    return { items: feed.items, sorted: feed.items.length > 0 && feed.items.every((x) => x.at !== undefined) };
  }
  if (site.cut) throw new ReadError('tooBig');
  const list = pickList(understand(() => readListPage(site.text, site.url)).groups, config.list, seen);
  if (!list) throw new LostError();
  return { items: list.items, sorted: false };
}
