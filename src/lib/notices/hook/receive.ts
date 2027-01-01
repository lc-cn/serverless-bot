import { createHash, createHmac } from 'node:crypto';
import { after } from 'next/server';
import { keepDbConnected } from '@/lib/database/keep-connected';
import { allowHook, allowHookCaller, noteWrongHook } from '@/lib/security/rate-limit';
import { secretEquals } from '@/lib/webhook/verify-secret';
import { readsChinese } from '../compose';
import { assertConnected, deliverOutgoing } from '../deliver';
import { enqueueNotice, whyInactive } from '../inbox';
import type { NoticeItem } from '../settings';
import { getNotice, hasEvent, listEvents, noteDropped, noteProblem, noteReceived, noticeSecret, noticeSigning, type Notice } from '../store';
import { tellTrouble } from '../tell';
import { parseBody, readBody } from './body';
import { HOOK_READY, isRepo, needsFields, type HookApp, type HookConfig } from './config';
import { isJinshuju, pickItems, rawOf, readFields } from './fields';
import { readKnown } from './known';
import { readGitee, readGitHub } from './repo';

/** 收 GitHub、表单和其他软件发来的消息。存好了才回 200，对方没收到 200 时有的会再发 */

const MINUTE = 60_000;
/** 同时在读的最多这么多，不让人用很慢的大内容占满内存 */
const MAX_READING = 120;
let reading = 0;

const HEADERS = { 'Cache-Control': 'no-store' };
/** 各家认的写法不同：飞书看 code，企业微信和钉钉看 errcode */
const received = () => Response.json({ ok: true, code: 0, errcode: 0 }, { headers: HEADERS });
const refuse = (status: number, error: string) => Response.json({ ok: false, code: status, errcode: status, error }, { status, headers: status === 429 || status === 503 ? { ...HEADERS, 'Retry-After': '60' } : HEADERS });

const dropped = new Map<string, number>();
/** 来得太快的只记个数。很多个一起来时合成一次写，不让数据库跟着忙 */
function countDropped(id: string): void {
  const waiting = dropped.has(id);
  dropped.set(id, (dropped.get(id) ?? 0) + 1);
  if (waiting) return;
  after(async () => {
    const count = dropped.get(id) ?? 0;
    dropped.delete(id);
    await noteDropped(id, count).catch((e) => console.warn('[hook] count failed', { id }, String(e).slice(0, 120)));
  });
}

/** GitHub 签的是原文；Gitee 可以直接放密码，也可以签时间 */
function signedBy(app: HookApp, headers: Headers, bytes: Buffer, secret: string): boolean {
  if (app === 'github') return secretEquals(headers.get('x-hub-signature-256')?.trim().toLowerCase(), `sha256=${createHmac('sha256', secret).update(bytes).digest('hex')}`);
  const given = headers.get('x-gitee-token')?.trim();
  if (secretEquals(given, secret)) return true;
  const at = headers.get('x-gitee-timestamp')?.trim() ?? '';
  // Gitee 的说明：时间和现在差一小时以上的不算
  if (!/^\d{13}$/.test(at) || Math.abs(Date.now() - Number(at)) > 60 * MINUTE) return false;
  const sign = createHmac('sha256', secret).update(`${at}\n${secret}`).digest('base64');
  return secretEquals(given, sign) || secretEquals(given, encodeURIComponent(sign));
}

/** 同一件事只发一次。自己没有编号的，一分钟内一模一样的算重复 */
async function keyOf(notice: Notice, headers: Headers, body: unknown, bytes: Buffer): Promise<string | null> {
  const delivery = headers.get('x-github-delivery')?.trim();
  if (delivery) return `github:${delivery}`;
  const digest = createHash('sha256').update(bytes).digest('hex');
  // 金数据没等到回应会再发，最多六次，要隔几分钟。内容里有序号，一样的就是同一份
  if (isJinshuju(body) && body.entry.serial_number != null) return `entry:${digest}`;
  const minute = Math.floor(Date.now() / MINUTE);
  return (await hasEvent(notice.id, `${digest}:${minute - 1}`, Date.now() - MINUTE)) ? null : `${digest}:${minute}`;
}

/** reason：没法发，要告诉主人的。check：照样发，顺便提醒主人。没说要告诉的，主人在这一条的页面上看得到 */
type Reading = { items: NoticeItem[]; raw?: string; hold?: boolean; reason?: string; check?: string } | null;

function readRepo(app: 'github' | 'gitee', event: string, headers: Headers, body: unknown, config: HookConfig, zh: boolean): Reading {
  const news = app === 'github' ? readGitHub(event, body, zh) : headers.get('x-gitee-ping') === 'true' ? { ping: true as const } : readGitee(event, body, zh);
  const name = app === 'github' ? 'GitHub' : 'Gitee';
  if (news && 'ping' in news) return { items: [{ title: zh ? `${name} 接通了` : `${name} is connected` }], hold: true };
  return news && config.events.includes(news.event) ? { items: news.items } : null;
}

function readOther(body: unknown, config: HookConfig, zh: boolean): NonNullable<Reading> {
  const fields = readFields(body);
  const known = config.app === 'other' ? readKnown(body, zh) : null;
  const raw = rawOf(Boolean(known), fields);
  const all = [{ title: zh ? '收到一份' : 'Received', lines: fields.filter((x) => x.value).slice(0, 30).map(({ key, value }) => ({ label: key, value })) }];
  if (config.fields.length) {
    const items = pickItems(fields, config.fields, zh);
    const blank = !fields.some((x) => x.value && config.fields.some((y) => y.key === x.key));
    return items
      ? { items, raw, ...(blank ? { check: zh ? '有一份里，选好的几项都是空的。可能是表单改了题，请看看要不要重新选。' : 'One entry had nothing in the chosen fields. The form may have changed, so check whether to choose again.' } : {}) }
      : { items: all, raw, hold: true, reason: zh ? '收到的内容变了，选好要发的几项一项都没有。请重新选一次。' : 'What we receive has changed and none of the chosen fields are in it. Please choose again.' };
  }
  if (known && !needsFields(config)) return { items: [known], raw };
  return { items: all, raw, hold: true };
}

const NOT_CHOSEN = { zh: '收到了内容，但还没选要发哪几项，所以没有发。', en: 'Content arrived, but you have not chosen which fields to send, so nothing was sent.' };

export async function receiveHook(request: Request, id: string, token: string): Promise<Response> {
  try {
    if (!HOOK_READY || !/^notice_[\w-]{1,80}$/.test(id) || !/^[\w-]{43}$/.test(token)) return refuse(404, 'not found');
    if (!allowHookCaller(request.headers)) return refuse(429, 'too many requests');
    const [notice, secret] = await Promise.all([getNotice(id), noticeSecret(id)]);
    // 没连上数据库时读到的也是空的，不能说成地址不对
    assertConnected();
    if (!notice || notice.kind !== 'hook' || !secret || !secretEquals(token, secret)) {
      noteWrongHook(request.headers);
      return refuse(404, 'not found');
    }
    if (await whyInactive(notice)) return received();
    if (!(await allowHook(id, notice.ownerId))) {
      countDropped(id);
      return refuse(429, 'too many requests');
    }
    if (reading >= MAX_READING) return refuse(503, 'busy');
    reading++;
    const bytes = await readBody(request).finally(() => reading--);
    keepDbConnected();
    return await accept(notice, request.headers, bytes);
  } catch (e) {
    console.error('[hook] receive failed', { id: id.slice(0, 90) }, String(e).slice(0, 300));
    return refuse(503, 'try again later');
  }
}

async function accept(notice: Notice, headers: Headers, bytes: Buffer | null): Promise<Response> {
  const { id, botId, ownerId, name } = notice;
  const config = notice.config as HookConfig;
  const zh = readsChinese(name);
  const say = (x: { zh: string; en: string }) => (zh ? x.zh : x.en);
  const remind = (trouble: 'source' | 'check', reason: string) => tellTrouble({ botId, ownerId, source: { kind: 'notice', id }, name, trouble, reason });
  const tell = (reason: string) =>
    after(async () => {
      await noteProblem(id, reason).catch(() => undefined);
      await remind('source', reason);
    });
  /** 密钥对得上、也读得懂。solved：以前说的问题不在了 */
  const arrived = (solved: boolean) => after(() => noteReceived(id, solved).catch(() => undefined));
  if (!bytes) {
    tell(say({ zh: '有一条内容超过 256 KB，没有收。', en: 'One message was over 256 KB and was not accepted.' }));
    return refuse(413, 'too large');
  }

  if (notice.signed && isRepo(config.app)) {
    const key = await noticeSigning(id);
    assertConnected();
    if (!key || !signedBy(config.app, headers, bytes, key)) {
      tell(say({ zh: '密钥对不上。请检查两边填的是不是同一个。', en: 'The secret does not match. Check that both sides use the same one.' }));
      return refuse(401, 'bad signature');
    }
  }
  const body = await parseBody(bytes, headers.get('content-type') ?? '');
  if (body === undefined || body === null) {
    tell(say({ zh: '收到的内容格式不对，读不出来。用飞书多维表格的，请检查请求体里的引号和逗号。', en: 'We could not read what arrived. Check that it is valid JSON.' }));
    return refuse(400, 'cannot read the content');
  }

  const fromGitHub = headers.get('x-github-event');
  const fromGitee = headers.get('x-gitee-event');
  const repo = fromGitHub ? ('github' as const) : fromGitee ? ('gitee' as const) : null;
  if (!repo && isRepo(config.app)) return refuse(400, `not a ${config.app} message`);
  let placeholder = false;
  let read = repo ? readRepo(repo, (fromGitHub ?? fromGitee)!, headers, body, config, zh) : readOther(body, config, zh);
  if (!read) {
    // 没选的事不发。一件都没收到过时留下来，让主人知道接通了
    if ((await listEvents(id, 1)).some((x) => x.at > (notice.addressAt ?? 0))) {
      arrived(true);
      return received();
    }
    placeholder = true;
    read = { items: [{ title: say({ zh: '接通了。这件事没有勾选，所以没有发', en: 'Connected. This event is not chosen, so it was not sent' }) }], hold: true };
  }

  // 还在等主人选要发哪几项的，重发一次不算解决
  const unchosen = Boolean(read.hold && read.raw);
  const key = await keyOf(notice, headers, body, bytes);
  if (!key) {
    arrived(!unchosen && !read.reason);
    return received();
  }
  // 占位的用另一个编号：以后勾上了，对方重发时还能发
  const got = await enqueueNotice(id, placeholder ? `seen:${key}` : key, read.items, {
    raw: read.raw,
    hold: read.hold,
    later: (join) =>
      after(async () => {
        await join();
        await deliverOutgoing();
      }),
  });
  // 刚建好时主人就在页面上，不用另外提醒
  const nudge = got === 'held' && unchosen && !read.reason && Date.now() - notice.updatedAt > 60 * MINUTE;
  arrived(!read.reason && !nudge && (got === 'held' || !unchosen));
  const { check } = read;
  if (got === 'queued' && check) after(() => remind('check', check));
  if (got === 'held' && read.reason) tell(read.reason);
  if (nudge) tell(say(NOT_CHOSEN));
  return received();
}
