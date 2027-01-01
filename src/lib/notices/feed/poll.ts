import { ownerReadsChinese } from '@/lib/bots/owner-notice';
import { DEFAULT_BOT_SETTINGS, getBotSettings } from '@/lib/bots/bot-settings';
import { getPaidRateLimits } from '@/lib/billing/plan';
import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { deliverOutgoing } from '../deliver';
import { enqueueNotice, isWanted, whyInactive } from '../inbox';
import { claimCheck, dueChecks, getNotice, listEvents, noteChecked, noteFailed, resetState, saveCheck, type Check, type Notice } from '../store';
import { tellTrouble } from '../tell';
import { LISTS_READY, MAX_LISTED, type FeedConfig } from './config';
import { itemsOf, LostError } from './look';
import { hostOf, isHeld, ReadError, readSite, restingUntil, type Site } from './read';
import { digest, type Found } from './scan';
import { findNew, looksReplaced, newSince, nextCheck, remember } from './compare';

/** 定时看网站有没有新内容 */

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;
const LANES = 3;
/** 开始读以后最多要这么久 */
const ONE_READ_MS = 12_000;
/** 连着几次才说：网站偶尔会抽风 */
const TELL_AFTER = 3;
/** 已经告诉主人的，隔久一点再试 */
const BROKEN_EVERY_MS = 2 * 60 * MINUTE;
const INACTIVE_EVERY_MS = 5 * MINUTE;

/** 付费版看得勤一些 */
export const minutesFor = async (ownerId: string): Promise<number> => ((await getPaidRateLimits(ownerId)) ? 5 : 30);

const postpone = (id: string, generation: string, until: number) => db.execute('UPDATE notice_state SET next_check_at = ? WHERE notice_id = ? AND generation = ? AND next_check_at < ?', [until, id, generation, until]);

class ChangedError extends Error {}

/** 有新内容的排上，返回 true */
async function handle(notice: Notice, check: Check, site: Site | null): Promise<boolean> {
  const { id } = notice;
  const config = notice.config as FeedConfig;
  const { generation, seen } = check;
  if (!site) {
    await noteChecked(id, generation);
    return false;
  }
  const { items, sorted } = itemsOf(config, site, seen && new Set(seen));
  const { fresh, known } = seen ? findNew(items, seen, sorted) : { fresh: newSince(items, check.since, config.sample), known: 0 };
  if (config.list && seen && looksReplaced(items.length, known)) throw new ChangedError();

  let queued = false;
  const wanted = fresh.filter((x) => isWanted(notice.words, x));
  if (wanted.length) {
    // 存下来以后、记住见过的之前断了，下次算出来的编号还是一样，不会发两遍
    const key = `${generation}\n${digest((seen ?? []).join())}`;
    const add = (list: Found[], name: string) => enqueueNotice(id, name, list.slice(0, MAX_LISTED).map(({ title, url }) => ({ title, url })), { more: Math.max(0, list.length - MAX_LISTED), picked: true, generation });
    let got = await add(wanted, key);
    if (got === 'duplicate') {
      // 断了的这段时间里又多出来的
      const row = await db.queryOne<{ last_ok_at: number | null }>('SELECT last_ok_at FROM notice_state WHERE notice_id = ?', [id]);
      const since = (await listEvents(id)).filter((x) => x.at >= Math.max(check.since, Number(row?.last_ok_at ?? 0)));
      const sent = new Set(since.flatMap((x) => x.items.map((i) => `${i.title}\n${i.url ?? ''}`)));
      const told = since.reduce((sum, x) => sum + x.items.length + (x.more ?? 0), 0);
      const rest = wanted.filter((x) => !sent.has(`${x.title}\n${x.url ?? ''}`)).slice(0, Math.max(0, wanted.length - told));
      if (rest.length) got = await add(rest, `${key}\n${digest(rest.map((x) => x.keys[0]).join())}`);
    }
    // 中途停掉了或者换了网站，不能当成见过了
    if (got === 'skipped') return false;
    queued = got === 'queued';
  }
  await saveCheck(id, generation, { etag: site.etag, lastModified: site.lastModified, seen: remember(items, seen ?? []) });
  return queued;
}

type Why = { zh: string; en: string; /** 不用等一天 */ soon: boolean };
function explain(e: unknown): Why {
  const say = (zh: string, en: string, soon = true): Why => ({ zh, en, soon });
  if (e instanceof ChangedError) return say('页面上的文章几乎全变了，可能改版了。请点修改，重新看一下网站并确认', 'Almost every post on the page changed, the site may have been redesigned. Edit this message, check the site again and confirm');
  if (e instanceof LostError) return say('找不到原来的更新列表了，可能改版了。请点修改，重新看一下网站', 'The list we were following is gone, the site may have been redesigned. Edit this message and check the site again');
  if (!(e instanceof ReadError)) return say('读这个网站时出了错', 'Something went wrong while reading the site', false);
  const code = e.status ? `（HTTP ${e.status}）` : '';
  const codeEn = e.status ? ` (HTTP ${e.status})` : '';
  switch (e.problem) {
    case 'gone':
      return say(`这个网页不在了${code}`, `The page is gone${codeEn}`);
    case 'refused':
      return say(`网站不让我们读${code}`, `The site refuses to be read${codeEn}`);
    case 'bad':
    case 'unsupported':
    case 'banned':
      return say('这个网址不能看，请换一个', 'This address cannot be followed, please use another one');
    case 'tooBig':
    case 'odd':
      return say('网站的内容读不懂了，可能改版了', 'We can no longer read this site, it may have been redesigned');
    case 'often':
      return say('看这个网站的人太多，已经一天没轮到，请换一个网址', 'Too many people follow this site, we have not been able to check it for a day', false);
    case 'busy':
      return say(`网站一直让我们等，已经一天没读到${code}`, `The site keeps asking us to wait, nothing read for a day${codeEn}`, false);
    default:
      return say(`已经一天打不开这个网站${code}`, `The site has been unreachable for a day${codeEn}`, false);
  }
}

async function onFailed(notice: Notice, check: Check, error: unknown, now: number): Promise<void> {
  const { id, botId, ownerId, name } = notice;
  const { generation } = check;
  const why = explain(error);
  if (!(error instanceof ReadError || error instanceof LostError || error instanceof ChangedError)) console.error('[notices] feed failed', { id }, String(error).slice(0, 300));
  const broken = why.soon ? check.failCount + 1 >= TELL_AFTER : check.failingSince !== null && now - check.failingSince >= DAY_MS;
  const row = await db.queryOne<{ problem: string | null }>('SELECT problem FROM notice_state WHERE notice_id = ? AND generation = ?', [id, generation]);
  // 说过的一直留到读成功，不然两种问题轮着来会一直提醒
  let problem = row?.problem ?? null;
  if (broken) {
    problem = ownerReadsChinese(name, await getBotSettings(botId).catch(() => DEFAULT_BOT_SETTINGS)) ? why.zh : why.en;
    // 换了网站的不用说；同一件事只说一次，列表上一直写着
    if (row && row.problem == null) await tellTrouble({ botId, ownerId, source: { kind: 'notice', id }, name, trouble: 'source', reason: problem });
  }
  await noteFailed(id, generation, problem, now);
  const until = Math.max(problem ? now + BROKEN_EVERY_MS : 0, (error instanceof ReadError && error.until) || 0);
  if (until) await postpone(id, generation, until);
}

type Due = { notice: Notice; config: FeedConfig };

/** 停着的不查，也忘掉见过的，恢复后从新的开始：最多早到上一次来看它停没停。能查的返回 */
async function prepare(id: string, now: number): Promise<Due | null> {
  const notice = await getNotice(id);
  if (!notice) return null;
  if (!(await whyInactive(notice))) return { notice, config: notice.config as FeedConfig };
  // 先占住：刚重新打开的可能已经在看了，不能把它记下的清掉
  if (await claimCheck(notice, now + INACTIVE_EVERY_MS, now)) {
    await resetState(notice, now);
    await claimCheck(notice, now + INACTIVE_EVERY_MS, now);
  }
  return null;
}

/** 同一个网站的一个接一个读 */
async function runHost(list: Due[], deadline: number): Promise<number> {
  let queued = 0;
  /** 刚读过的，网址和上次的记号都一样时不用再读 */
  let last = null as { key: string; site: Promise<Site | null> } | null;
  // 一样的网址排在一起，其余还是等得最久的在前
  const bySource = new Map<string, Due[]>();
  for (const x of list) bySource.set(x.config.source, [...(bySource.get(x.config.source) ?? []), x]);
  for (const { notice, config } of [...bySource.values()].flat()) {
    const now = Date.now();
    if (now + ONE_READ_MS > deadline) break;
    const rest = restingUntil(config.source, now);
    const check = await claimCheck(notice, rest ?? nextCheck(config.source, (await minutesFor(notice.ownerId)) * MINUTE, now), now);
    if (!check) continue;
    try {
      // 没轮到的也记着，太久了要告诉主人
      if (rest) throw new ReadError(isHeld(config.source, now) ? 'busy' : 'often', undefined, rest);
      if (config.list && !LISTS_READY) throw new ReadError('unsupported');
      const key = JSON.stringify([config.source, check.etag, check.lastModified]);
      if (last?.key !== key) last = { key, site: readSite(config.source, check) };
      if (await handle(notice, check, await last.site)) queued++;
    } catch (e) {
      await onFailed(notice, check, e, now).catch((x) => console.error('[notices] feed failed', { id: notice.id }, String(x).slice(0, 300)));
    }
  }
  return queued;
}

/** 刚保存、刚重新打开的马上看一次，不等下一分钟。没轮到的由 pollDueFeeds 接着 */
export async function checkSoon(id: string): Promise<void> {
  try {
    const due = await prepare(id, Date.now());
    if (due && (await runHost([due], Date.now() + 2 * ONE_READ_MS))) await deliverOutgoing();
  } catch (e) {
    console.error('[notices] feed failed', { id }, String(e).slice(0, 300));
  }
}

let running = false;

/** 查到时间的网站，有新内容时交给 enqueueNotice。每分钟调用一次，到 deadline 就停，剩下的下一分钟接着查。返回排上了几条，有的话马上发 */
export async function pollDueFeeds(deadline: number): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const now = Date.now();
    const byHost = new Map<string, Due[]>();
    for (const id of await dueChecks(now)) {
      const due = await prepare(id, now).catch((e) => void console.error('[notices] feed failed', { id }, String(e).slice(0, 300)));
      if (due) byHost.set(hostOf(due.config.source), [...(byHost.get(hostOf(due.config.source)) ?? []), due]);
    }
    const waiting = [...byHost.values()];
    let queued = 0;
    const lane = async () => {
      for (let list = waiting.shift(); list; list = waiting.shift()) queued += await runHost(list, deadline);
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    return queued;
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这些表
    if (isMissingTable(e)) return 0;
    throw e;
  } finally {
    running = false;
  }
}
