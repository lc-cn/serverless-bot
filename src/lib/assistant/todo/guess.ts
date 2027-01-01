import type { Item } from '../items';
import type { Ctx } from '../registry';
import type { Action, Plan } from '../turns';
import { eventKey } from '../turns';
import { setOf, type TodoAction } from './actions';
import { clearEn, hasTimeEn, readWhenEn, splitEn } from './en';
import { allFresh, justSetOf, openTodos, searchItems, type Todo } from './find';
import { addOf, addZh, askDone, askDrop, asksEn, CALL, CALL_EN, CHAT, clear, DOES, dropOf, LEAD, LEAD_EN, NEVER_MIND, pick, plan, QUESTION, say, tidy, tidyEn, timeFirst, trimSaid } from './rules';
import { repeatOf, sayRepeat } from './repeat';
import { doneChange, schedule, single, type Scheduled, type When } from './timing';
import { addDays, atLocal, HOUR, localOf, MINUTE, sayClock, sayTime } from './time';
import { hintPart, readSpan, readWhen } from './zh';

/** 没有 AI 时，规则认不全的话。能确定一半的问一句，别的说清差在哪、该怎么说。不直接设，也不直接删 */

const DROPS = /取消|删|不要了|停掉|关掉|(?:不用|别)再?(?:提醒|叫)|^(?:cancel|delete|remove|turn off)\b|^stop .*remind/i;
const CHANGES = /改[成到为]|换[成到]|挪|推迟|延后|提前|^(?:change|move|reschedule|push|snooze|delay|postpone)\b.*\b(?:to|by|it|minutes?|hours?)\b|\b(?:minutes?|hours?) (?:earlier|later)$/i;
/** 后面说了要做什么：是在设新的 */
const SETS = /(?:提醒|叫|喊|通知)(?:一下|一声)?我(?:一下|一声)?[^,，\s]|\bremind me\b/i;
const A_DAY = /(?:每天|一天|每日|天天)(?:要|得)?\s*([两二三四2-4])\s*[次遍回顿]|\b(?:(twice)|(two|three|four|[2-4]) times) (?:a|per|every|each) day\b/i;
const TIMES: Record<string, number> = { 两: 2, 二: 2, 三: 3, 四: 4, twice: 2, two: 2, three: 3, four: 4 };
const CLOCKS: Record<number, string[]> = { 2: ['08:00', '20:00'], 3: ['08:00', '12:00', '20:00'], 4: ['08:00', '12:00', '16:00', '20:00'] };
const BEFORE = /\s*(?:之前|以前|(?<!提)前)(?!后|天|台|面|往|门|妻|夫|任)/;
const ABOUT = /左右|大概|大约|差不多/g;
const NOT_DONE = /没|别|不|未|还[在差得]|先|快|该|要|去了$|怎么|想/;
/** 开会，提前十分钟提醒我 */
const AHEAD = /^(.+?)[\s,，]*(?:要|请)?提前(.{2,8}?)(?:提醒|叫|通知)(?:一下)?我(?:一下)?$/;

export async function guessTodo(ctx: Ctx): Promise<Plan | null> {
  const { person, zh, event } = ctx;
  const zone = person.timezone;
  const now = Date.now();
  const { text, asked } = trimSaid(ctx.text);
  if (!text) return null;
  const items = await openTodos(person.id);
  const ahead = AHEAD.exec(text);

  if (!asked && zh) {
    const did = finished(text, allFresh(items, now));
    const done = (x: Item) => setOf(x, 'done', doneChange(x, zone, now));
    if (did.sure.length) return did.sure.length === 1 ? plan(done(did.sure[0])) : pick('哪件做完了？', did.sure, zh, zone, done);
    if (did.maybe.length === 1) return askDone(did.maybe[0], done(did.maybe[0]), zh);
    if (did.maybe.length) return pick('哪件做完了？', did.maybe, zh, zone, done);
    const early = ahead && offerAhead(ctx, ahead[1], ahead[2], now);
    if (early) return early;
  }
  if (!asked && NEVER_MIND.test(text)) {
    const mine = await justSetOf(person.id, items, eventKey(event.id), now);
    return mine.length ? askDrop(mine, zh, zone, false) : null;
  }
  const sets = SETS.test(text) || Boolean(ahead && readWhen(ahead[1], zone, now));
  if (!sets && !asked && DROPS.test(text)) return whichDrop(ctx, text, items);
  if (!sets && !asked && CHANGES.test(text)) {
    if (!items.length) return say(zh ? '现在没有设着的提醒。' : 'You have no reminders set.');
    return say(zh ? '要改哪一件、改到什么时候？请连名字一起说，比如“把开会改成下午四点”。' : 'Which one, and to what time? Please say both, such as “change standup to 4pm”.');
  }
  return zh ? guessZh(ctx, text, asked, items, now) : guessEn(ctx, text, now);
}

/** “进完货了”“吃药了”：去掉“完、了”这些，剩下的字和哪件一样就是它。只对上一部分的，说了“完、过、好”也要先问 */
function finished(text: string, called: Todo[]): { sure: Todo[]; maybe: Todo[] } {
  const said = text.replace(/^我/, '').replace(/已经|刚才|刚刚|都|把|[\s,，]/g, '');
  if (!/了$|[完过好掉]$/.test(said) || NOT_DONE.test(said)) return { sure: [], maybe: [] };
  const words = [...said.replace(/[了完过好掉]/g, '')];
  if (words.length < 2 || words.length > 10) return { sure: [], maybe: [] };
  const near = called.filter((x) => x.text && words.every((c) => x.text!.includes(c)));
  const sure = near.filter((x) => [...x.text!.replace(/^(?:去|要|再)/, '').replace(/[了完过好掉\s]/g, '')].every((c) => words.includes(c)));
  return { sure, maybe: sure.length || !/[完过好掉]/.test(said) ? [] : near };
}

/** 明天下午三点开会，提前十分钟提醒我 */
function offerAhead(ctx: Ctx, event: string, before: string, now: number): Plan | null {
  const zone = ctx.person.timezone;
  const first = readWhen(event, zone, now);
  const span = readSpan(before);
  const what = first ? tidy(event.slice(first.length).replace(/^[\s,，的]+/, '')) : '';
  if (!first?.timed || !span || first.options.some((x) => x.repeat) || !what || !clear(what)) return null;
  const times = first.options.map((x) => schedule(x, zone, now)).filter((x): x is Scheduled => typeof x !== 'string').map((x) => x.timing.remindAt - span * MINUTE).filter((x) => x > now);
  return offerAt(ctx, what, times.map((x) => ({ timing: single(x), guessed: false })), now);
}

function whichDrop({ zh, person }: Ctx, text: string, items: Todo[]): Plan {
  if (!items.length) return say(zh ? '现在没有设着的提醒。' : 'You have no reminders set.');
  const words = text.replace(DROPS, ' ').replace(/的?提醒|把|掉|所有|全部|那个|那条|吧|了|\b(?:the|my|reminders?)\b/gi, ' ').trim();
  const near = searchItems(items, words);
  const mine = near.length ? near : items;
  const more = mine.length > 6 ? (zh ? `先列了最近的 6 件，别的可以说名字，比如“取消${mine[6].text ?? '开会'}”。` : `These are the next 6. For others, say the name, such as “cancel ${mine[6].text ?? 'standup'}”.`) : '';
  const lost = words && !near.length ? (zh ? '没找到你说的那件。' : 'I could not find that one. ') : '';
  if (mine.length === 1 && !lost) return askDrop(mine, zh, person.timezone, false);
  return pick(`${lost}${zh ? '要删掉哪一件？' : 'Which one should I delete?'}${more}`, mine, zh, person.timezone, (x) => dropOf(x, zh));
}

const keep = (zh: boolean) => ({ text: zh ? '不用' : 'No', actions: [{ do: 't.keep' }] as unknown as Action[] });
const call = (found: Scheduled, what: string) => [addOf(what, found)] as unknown as Action[];

/** 说了时间和事，没说要提醒：问一次 */
function offer(ctx: Ctx, what: string, options: When[], now: number): Plan | null {
  const zone = ctx.person.timezone;
  return offerAt(ctx, what, options.map((x) => schedule(x, zone, now)).filter((x): x is Scheduled => typeof x !== 'string'), now);
}
function offerAt({ zh, person: { timezone: zone } }: Ctx, what: string, good: Scheduled[], now: number): Plan | null {
  if (!good.length) return null;
  if (good.length === 1) {
    const [found] = good;
    const r = repeatOf({ repeat: found.timing.repeat, anchorDay: found.timing.anchorDay ?? null });
    const when = r ? sayRepeat(r, localOf(now, zone).date, zh) : sayTime(found.timing.remindAt, zone, now, zh);
    return ask(zh ? `要我叫你吗？${when}：${what}` : `Should I remind you ${when}: ${what}?`, [{ text: zh ? '到点叫我' : 'Remind me', actions: call(found, what) }, keep(zh)]);
  }
  return ask(zh ? `要我叫你吗：${what}？` : `Should I remind you: ${what}?`, [...good.slice(0, 4).map((x) => ({ text: sayTime(x.timing.remindAt, zone, now, zh), actions: call(x, what) })), keep(zh)]);
}
const ask = (words: string, choices: { text: string; actions: Action[] }[]): Plan => plan({ do: 't.ask', say: words, choices } as TodoAction);

async function guessZh(ctx: Ctx, text: string, asked: boolean, items: Todo[], now: number): Promise<Plan | null> {
  const zone = ctx.person.timezone;
  const lead = text.slice(LEAD.exec(text)![0].length);
  const wants = /提醒|闹钟|闹铃|(?:叫|喊|通知)(?:一下|一声)?我/.test(lead);
  const bare = (x: string) => tidy(x.replace(/(?:再|记得|要)?(?:提醒|叫|喊|通知)(?:一下|一声)?我(?:一下|一声)?/, ' ').replace(/^[\s,，]+|[\s,，]+$/g, ''));
  if (asked && !wants) return null;

  // 一天三次
  const times = A_DAY.exec(lead);
  const often = times && bare(lead.replace(times[0], ' '));
  if (often && clear(often, true) && !QUESTION.test(often)) return askTimes(ctx, often, times, now);
  if (wants && /每?隔.{1,3}天/.test(lead)) return say('“隔两天”有人指每两天，有人指每三天，所以没有设。请说“每两天”或“每三天”，比如“每两天早上九点提醒我浇花”。');

  // 今晚12点前交报告
  const before = BEFORE.exec(lead);
  if (before) {
    const left = lead.slice(0, before.index).replace(CALL, '').trim();
    const due = readWhen(left, zone, now);
    const what = bare(lead.slice(before.index + before[0].length));
    if (due && due.length === left.length && !due.options[0].repeat && what.length >= 2 && clear(what, true) && !CHAT.test(what)) return askBefore(ctx, what, due.options.at(-1)!, now);
    if (due && what) return say('有截止时间的，直接说想几点叫你就行，比如“每周四晚上八点提醒我交周报”。');
  }
  // 三点左右：就按三点
  if (ABOUT.test(lead)) {
    const made = await addZh(ctx, lead.replace(ABOUT, ''), now, items, null);
    if (made) return made;
  }
  if (!wants) {
    const body = hintPart(timeFirst(lead, zone, now) ?? lead);
    const first = readWhen(body, zone, now);
    const what = first ? tidy(body.slice(first.length).replace(/^[\s,，的]+/, '')) : '';
    return first && !first.options[0].repeat && what.length >= 2 && clear(what) && !QUESTION.test(what) && !CHAT.test(what) ? offer(ctx, what, first.options, now) : null;
  }
  return say('这句的时间我没认准，所以没有设。一句说一件事、一个时间就行，比如“明天下午三点提醒我开会”“每周一早上九点提醒我交周报”。');
}

/** 一天几次：先给几个平常的时间 */
function askTimes({ zh, person: { timezone: zone } }: Ctx, what: string, m: RegExpExecArray, now: number): Plan {
  const said = (m[1] ?? m[2] ?? m[3]).toLowerCase();
  const clocks = CLOCKS[TIMES[said] ?? Number(said)];
  const found = clocks.map((time) => schedule({ time, repeat: { unit: 'day' } }, zone, now)).filter((x): x is Scheduled => typeof x !== 'string');
  const list = clocks.map((x) => sayClock(x, zh)).join(zh ? '、' : ', ');
  const words = zh ? `每天${list} 叫你：${what}，可以吗？想换时间就一次说一个，比如“每天早上七点提醒我${what}”。` : `Every day at ${list}: ${what}. Is that right? For other times, say them one by one, such as “remind me to ${what} every day at 7am”.`;
  return ask(words, [{ text: zh ? '就这样' : 'Yes', actions: found.flatMap((x) => call(x, what)) }, keep(zh)]);
}

/** 有截止时间的：在那之前挑个时间叫 */
function askBefore({ zh, person: { timezone: zone } }: Ctx, what: string, due: When, now: number): Plan | null {
  const found = schedule(due.time ? due : { ...due, time: '00:00' }, zone, now);
  // 只说了“今天前”这样的
  if (typeof found === 'string') return null;
  const end = found.timing.remindAt;
  const { date } = localOf(end - 1, zone);
  const at = [due.time ? end - HOUR : null, atLocal(date, '09:00', zone), atLocal(date, '20:00', zone), atLocal(addDays(date, -1), '20:00', zone), now + HOUR].filter((x): x is number => x !== null && x > now + 5 * MINUTE && x < end);
  const times = [...new Set(at)].slice(0, 3).sort((a, b) => a - b);
  if (!times.length) return null;
  const words = zh ? `想什么时候叫你：${what}？点一个，或者说“今晚八点提醒我${what}”。` : `When should I remind you: ${what}? Pick one, or say “remind me to ${what} at 8pm”.`;
  return ask(words, [...times.map((x) => ({ text: sayTime(x, zone, now, zh).replace(/（.*?）| \(.*?\)/, ''), actions: call({ timing: single(x), guessed: false }, what) })), keep(zh)]);
}

function guessEn(ctx: Ctx, text: string, now: number): Plan | null {
  const said = text.slice(LEAD_EN.exec(text)![0].length);
  const body = said.replace(CALL_EN, '');
  const times = A_DAY.exec(body);
  const often = times && tidyEn(body.replace(times[0], ' ').replace(/\s+/g, ' '));
  if (often && clearEn(often)) return askTimes(ctx, often, times, now);
  const due = /^(.+?) (?:by|before) (.+)$/i.exec(body);
  const end = due && readWhenEn(due[2], ctx.person.timezone, now);
  const made = end && !end.options[0].repeat && !end.relative && clearEn(tidyEn(due[1])) && !/\b(?:minutes?|hours?|days?|weeks?)$/i.test(due[1]) ? askBefore(ctx, tidyEn(due[1]), end.options.at(-1)!, now) : null;
  if (made && (CALL_EN.test(said) || !asksEn(said))) return made;
  if (CALL_EN.test(said) || /\bremind me\b/i.test(said)) {
    const what = hasTimeEn(said) ? 'I was not sure about the time in that, so nothing was set.' : 'I did not get all of that, so nothing was set.';
    return say(`${what} Try one thing and one time, such as “remind me to call mom tomorrow at 3pm” or “remind me to join standup every weekday at 9:45am”.`);
  }
  if (asksEn(said)) return null;
  const found = splitEn(said, ctx.person.timezone, now);
  const what = found && tidyEn(found.text);
  return found && what && what.length >= 3 && clearEn(what) && !found.said.relative && !/\b(?:is|are|was|am)\b/i.test(what) && (!found.said.options[0].repeat || found.said.timed || DOES.test(what)) ? offer(ctx, what, found.said.options, now) : null;
}
