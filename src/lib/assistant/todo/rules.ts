import { latestAsk } from '../asks';
import type { Item } from '../items';
import type { Ctx } from '../registry';
import { eventKey, type Action, type Plan } from '../turns';
import { BUTTON, clip, MARK, nameButtons, setOf, type TodoAction } from './actions';
import { splitEn } from './en';
import { calledOf, freshCalled, lastOf, openTodos, quotedIn, searchItems, type Todo } from './find';
import { repeatOf } from './repeat';
import { doneChange, laterChange, nagChange, schedule, tomorrowOf, type Scheduled, type When } from './timing';
import { addDays, atLocal, HOUR, localOf, sayClock, sayDate } from './time';
import { readWhen, type Said } from './zh';

/** 不经过 AI 的常见说法。整句每个字都认得才算，别的返回 null */

const plan = (...actions: TodoAction[]): Plan => ({ actions: actions as unknown as Action[] });
export const addOf = (text: string, { timing, guessed }: Scheduled, ask?: string): TodoAction => ({ do: 't.add', text: clip(text), ...timing, ...(guessed ? { guessed } : {}), ...(ask ? { ask } : {}) });

const LEAD = /^(?:(?:你|请|麻烦你?|帮我|帮忙|给我|到时候?|记得|嗯+|那|好的|好)[\s,，]*)*/;
const CALL = /^(?:再)?(?:(?:提醒|叫|喊|通知|催)(?:一下|一声)?我(?:一下|一声)?|提醒我?一下|叫醒我)/;
const CALL_END = /[\s,，]*(?:记得|要|再)?(?:提醒|叫|喊|通知)(?:一下|一声)?我(?:一下|一声)?$/;
/** 要做的事里有这些字，就可能还有别的意思：时间、条件、第二件事。替别人设的也不认 */
const UNSURE =
  /[\n,，。；;.!！?？]|提前|之前|以前|为止|直到|截止|\d\s*[点:：]\s*\d?|[一二两三四五六七八九十]点|每|再(?:叫|提醒|催|过)|别催|催|今天|明天|后天|今晚|明早|明晚|昨天|[周期][一二三四五六日天末]|星期|礼拜|\d\s*[号日月]|[一二三四五六七八九十][号月]|分钟|小时|钟头|天[后前]|如果|要是|的时候|然后|还有|同时|不用|不要|不是|取消|改成|改到|算了|提醒我|叫我|(?:吗|呢|么|没有|什么)$/;
const OTHERS = /^(?:们|(?:老?[爸妈]|爷|奶|姥|外[公婆]|老[婆公板师]|[儿孙][子女]|女儿|[弟哥姐妹]|家人|家里|朋友|同事|孩子|宝宝|的))/;
const QUESTION = /(?:吗|呢|么|没有|什么|多少|几)[?？]?$|[?？]$/;

const tidy = (text: string) => text.replace(/^[\s,，:：]+/, '').replace(/^(?:记得|别忘了|该|要)(?=.)/, '').replace(/[\s。.!！~～]+$/, '').replace(/(?<=.)[吧哦啊哈]$/, '');
const clear = (text: string) => !UNSURE.test(text) && !OTHERS.test(text);

const DONE = /^我?(?:已经)?都?(?:好了|(?:做|弄|办|搞|处理|吃|喝|打|交|写|买)(?:完|好|定)(?:成)?了|(?:做|吃|喝|打|交|买|办|拿|取|还|付|发|寄|写)(?:过)?了)(?:啦)?$|^(?:搞定|完成|已完成|做完|done|finished|did it)$/i;
const ALL_DONE = /^(?:全|全部|都)(?:好了|(?:做|弄|办|搞)(?:完|好|定)(?:成)?了)$|^all done$/i;
const HOUR_LATER = /^(?:晚|过|再过|晚个|推迟)一?个?(?:小时|钟头)(?:再(?:说|叫我|提醒我))?$|^晚点(?:儿)?(?:再)?(?:说|叫我|提醒我)?$|^(?:等会儿?|待会儿?|过会儿?)(?:再)?(?:说|叫我|提醒我)$|^(?:in 1 hour|later|snooze)$/i;
const TOMORROW = /^明天(?:再说|再叫我|再提醒我)$|^tomorrow$/i;
const STOP = /^(?:这条|这个|那条|那个|刚才那[条个])?(?:别|不要|不用)(?:再|老)?催(?:了|我|我了)?$|^stop nudging$/i;
const KEEP_ON = /^(?:这条|这个|那条|那个|刚才那[条个])?(?:要)?一直催(?:我)?(?:到(?:我)?(?:做完|完成|做好)(?:为止)?)?$|^keep nudging(?: me)?(?: until (?:it.?s )?done)?$/i;
const DROP = /^(?:把)?(?:刚才|刚刚|刚|上面)?(?:设)?(?:的)?(?:这|那|上一)?[个条件]?(?:提醒)?(?:不要了|取消(?:掉|了|吧)?|删掉(?:吧)?|删了(?:吧)?|算了)$|^(?:cancel|delete|remove) (?:that|it|the last one)$/i;
const LIST = /^(?:我|看看|看一?下|查一?下|列一?下)*(今天|明天|后天|这周|本周|下周)?(?:还)?(?:有|要做)?(?:什么|哪些|啥)?(?:的)?(?:事(?:情|儿)?|提醒|安排|要做的(?:事)?|待办|没做完的|没做的)(?:要做|没做|没做完)?$|^(今天|明天|后天|这周|本周|下周)(?:我)?(?:还)?(?:要|得)?(?:做|干)(?:什么|啥|哪些)(?:事)?$|^(?:what(?:'|’)?s left|my reminders|list reminders|what do i have to do)$/i;
const ASKS = /什么|哪些|啥|看|查|列|提醒$|待办$|要做的|没做/;
const CHANGE = /^(?:把)?(?:刚才|刚刚)?(?:这|那)?[个条件]?(?:提醒)?(?:时间)?(?:改成|改到|换成|换到|挪到|推迟到|提前到)/;
const CHANGE_NAMED = /^把?(.{2,20}?)(?:的时间|的提醒)?(?:改成|改到|换到|挪到|推迟到|提前到)/;
/** 记东西，由 notes 管 */
const NOTE = /^(?:请)?(?:帮我)?(?:记一?下|记住|记着|记录)/;

export async function readTodo(ctx: Ctx): Promise<Plan | null> {
  const { person, zh, event } = ctx;
  const zone = person.timezone;
  const now = Date.now();
  const text = ctx.text
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s。.!！~～?？]+$/, '');
  const asked = QUESTION.test(ctx.text.trim());
  if (!text || NOTE.test(text)) return null;

  const items = await openTodos(person.id);
  const quoted = ctx.quoted?.ours ? quotedIn(items, ctx.quoted.text) : [];
  const called = () => (quoted.length ? quoted : freshCalled(items, now));
  const last = async () => (quoted.length ? quoted : lastOf(person.id, items, eventKey(event.id), now));

  // 名字按钮：✓ 吃药
  if (text.startsWith(MARK.trim())) {
    const batch = calledOf(items, now);
    const i = nameButtons(batch, zh, MARK).indexOf(text);
    return i < 0 ? null : plan(setOf(batch[i], 'done', doneChange(batch[i], zone, now)));
  }
  if (!asked && (ALL_DONE.test(text) || DONE.test(text))) {
    const mine = called();
    if (!mine.length) return isButton(text) ? say(zh ? '现在没有等你做完的。' : 'Nothing is waiting to be done.') : null;
    if (mine.length === 1 || ALL_DONE.test(text)) return plan(...mine.map((x) => setOf(x, 'done', doneChange(x, zone, now))));
    return pick(zh ? '哪件做完了？' : 'Which one is done?', mine, zh, (x) => setOf(x, 'done', doneChange(x, zone, now)));
  }
  if (!asked && (HOUR_LATER.test(text) || TOMORROW.test(text))) {
    const mine = called();
    if (!mine.length) return isButton(text) ? say(zh ? '现在没有在叫你的。' : 'Nothing is calling you right now.') : null;
    return plan(...mine.map((x) => setOf(x, 'later', laterChange(x, TOMORROW.test(text) ? tomorrowOf(x, zone, now) : now + HOUR))));
  }
  if (!asked && (STOP.test(text) || KEEP_ON.test(text))) {
    const mine = await last();
    return mine.length ? plan(...mine.map((x) => setOf(x, 'nag', nagChange(x, STOP.test(text) ? 'off' : 'on', zone, now)))) : null;
  }
  if (!asked && DROP.test(text) && /[个条件刚上把提]|that|it|last/.test(text)) {
    const mine = await last();
    if (!mine.length) return null;
    if (mine.length === 1) return plan(dropOf(mine[0], zh));
    return pick(zh ? '删掉哪一件？' : 'Which one should I delete?', mine, zh, (x) => dropOf(x, zh));
  }
  const listed = LIST.exec(text);
  if (listed && (ASKS.test(text) || !zh)) return plan({ do: 't.list', ...rangeOf(listed[1] ?? listed[2], localOf(now, zone).date) });

  const moved = CHANGE.exec(text) ?? CHANGE_NAMED.exec(text);
  if (moved && !asked) {
    const mine = moved[1] ? searchItems(items, moved[1], true) : await last();
    const said = readWhen(text.slice(moved[0].length), zone, now);
    if (mine.length !== 1 || !said || tidy(text.slice(moved[0].length + said.length))) return null;
    return changeTime(ctx, mine[0], said, now);
  }
  if (asked) return null;
  return zh ? addZh(ctx, text, now, items) : addEn(text, zone, now);
}

const isButton = (text: string) => Object.values(BUTTON).some((b) => b.zh === text || b.en === text);
const say = (text: string): Plan => ({ actions: [], say: text });
export const dropOf = (item: Item, zh: boolean): TodoAction => ({ do: 't.drop', id: item.id, text: item.text ?? (zh ? '那条提醒' : 'that reminder') });

/** 几件里挑一件 */
export function pick(question: string, items: Item[], zh: boolean, make: (item: Item) => TodoAction): Plan {
  const shown = items.slice(0, 6);
  const names = nameButtons(shown, zh);
  return plan({ do: 't.ask', say: question, choices: shown.map((x, i) => ({ text: names[i], actions: [make(x)] as unknown as Action[] })) });
}

function rangeOf(word: string | undefined, today: string): { from?: string; to?: string } {
  if (!word) return {};
  const ahead = ['今天', '明天', '后天'].indexOf(word);
  if (ahead >= 0) return { from: addDays(today, ahead), to: addDays(today, ahead) };
  const sunday = addDays(today, (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7);
  return word === '下周' ? { from: addDays(sunday, 1), to: addDays(sunday, 7) } : { from: today, to: sunday };
}

/** 说好了的直接设；有几种可能的出按钮。都不成时说明原因 */
function settle(ctx: Pick<Ctx, 'zh' | 'person'>, options: When[], now: number, make: (found: Scheduled) => TodoAction): Plan | null {
  const { zh } = ctx;
  const zone = ctx.person.timezone;
  const tried = options.map((w) => schedule(w, zone, now));
  const good = tried.filter((x): x is Scheduled => typeof x !== 'string');
  if (good.length === 1) return plan(make(good[0]));
  if (good.length > 1) {
    const choices = good.map((x) => ({ text: buttonTime(x, good, zone, now, zh), actions: [make(x)] as unknown as Action[] }));
    return plan({ do: 't.ask', say: zh ? '是哪个时间？' : 'Which time do you mean?', choices });
  }
  return tried.every((x) => x === 'past') ? say(zh ? '这个时间已经过了。要什么时候叫你？请把整句再说一遍。' : 'That time has already passed. Please say the whole thing again with a later time.') : null;
}

/** 按钮上的时间尽量短：同一天的只写几点 */
function buttonTime({ timing }: Scheduled, all: Scheduled[], zone: string, now: number, zh: boolean): string {
  const at = (x: Scheduled) => localOf(x.timing.remindAt, zone);
  const { date, time } = at({ timing } as Scheduled);
  const clock = sayClock(time, zh);
  if (timing.repeat || all.every((x) => at(x).date === date)) return clock;
  const today = localOf(now, zone).date;
  const near = (zh ? ['今天', '明天', '后天'] : ['Today', 'Tomorrow'])[[0, 1, 2].findIndex((n) => addDays(today, n) === date)];
  return zh ? `${near ?? sayDate(date, today, true).split(' ')[0]}${clock}` : `${near ?? sayDate(date, today, false)} ${clock}`;
}

async function addZh(ctx: Ctx, text: string, now: number, items: Todo[]): Promise<Plan | null> {
  const zone = ctx.person.timezone;
  const body = text.slice(LEAD.exec(text)![0].length);
  const first = readWhen(body, zone, now);
  if (first) {
    const rest = body.slice(first.length).replace(/^[\s,，]+/, '');
    if (!rest) return answerAsk(ctx, first, now);
    const call = CALL.exec(rest);
    if (call) {
      const what = tidy(rest.slice(call[0].length));
      if (!what) {
        // “20 分钟后再叫我”：正在叫的那件晚点再叫
        const mine = first.relative || /^再/.test(call[0]) ? freshCalled(items, now) : [];
        if (mine.length) return settleLater(ctx, mine, first, now);
        if (/^再/.test(call[0])) return null;
      }
      return what && !clear(what) ? null : make(ctx, what || (call[0].includes('醒我') && call[0].startsWith('叫醒') ? '起床' : '时间到了'), first, now);
    }
    const end = CALL_END.exec(rest);
    if (end) {
      const what = tidy(rest.slice(0, end.index));
      return what && clear(what) ? make(ctx, what, first, now) : null;
    }
    // “每月 10 号还信用卡”：没说提醒也听得懂；只说一次的说不准是不是要提醒
    const what = tidy(rest);
    return first.dated && first.options[0].repeat && what.length >= 2 && clear(what) && !QUESTION.test(what) ? make(ctx, what, first, now) : null;
  }
  const call = CALL.exec(body);
  if (!call || /^再/.test(call[0])) return null;
  const rest = body.slice(call[0].length).replace(/^[\s,，]+/, '');
  const said = readWhen(rest, zone, now);
  const what = tidy(said ? rest.slice(said.length) : rest);
  if (!what || !clear(what)) return null;
  return said ? make(ctx, what, said, now) : askTime(ctx, what, now);
}

const settleLater = (ctx: Ctx, mine: Item[], said: Said, now: number): Plan | null => {
  const found = said.options.length === 1 ? schedule(said.options[0], ctx.person.timezone, now) : 'bad';
  return typeof found === 'string' || found.timing.repeat ? null : plan(...mine.map((x) => setOf(x, 'later', laterChange(x, found.timing.remindAt))));
};

function make(ctx: Ctx, what: string, said: Said, now: number, ask?: string): Plan | null {
  const zone = ctx.person.timezone;
  const today = localOf(now, zone).date;
  const [only] = said.options;
  // “今天提醒我交电费”，九点已经过了
  if (!said.timed && !said.part && said.options.length === 1 && only.date === today && schedule(only, zone, now) === 'past') return askTime(ctx, what, now, today);
  return settle(ctx, said.options, now, (x) => addOf(what, x, ask));
}

/** 没说什么时候：给几个现成的，也可以自己说 */
function askTime({ zh, person: { timezone: zone } }: Ctx, what: string, now: number, only?: string): Plan {
  const { date, time } = localOf(now, zone);
  const tonight = atLocal(date, '20:00', zone)!;
  const morning = atLocal(addDays(date, 1), '09:00', zone)!;
  const times = [
    { text: zh ? '一小时后' : 'In an hour', at: now + HOUR },
    ...(tonight > now + HOUR ? [{ text: zh ? '今晚8:00' : 'Tonight 8:00', at: tonight }] : []),
    ...(only ? [] : [{ text: time < '05:00' ? (zh ? '明天早上9:00' : 'Tomorrow 9:00') : zh ? '明早9:00' : 'Tomorrow 9:00', at: morning }]),
  ];
  return plan({
    do: 't.ask',
    say: zh ? `什么时候叫你：${what}？点一个，或者直接说时间，比如“下午三点”。` : `When should I remind you: ${what}? Pick one, or tell me a time.`,
    choices: times.map(({ text, at }) => ({ text, actions: [addOf(what, { timing: { repeat: null, anchorDay: null, occurrenceAt: at, remindAt: at, nextAt: null, nagCount: 0 }, guessed: false })] as unknown as Action[] })),
  });
}

/** 我们刚问了什么时候，他只回了一个时间 */
async function answerAsk(ctx: Ctx, said: Said, now: number): Promise<Plan | null> {
  const ask = await latestAsk(ctx.person.id);
  if (!ask || ask.used || now - ask.createdAt > HOUR) return null;
  const adds = ask.choices.map((c) => c.actions).filter((list) => list.length === 1).map(([a]) => a as unknown as TodoAction);
  const [first] = adds;
  if (adds.length !== ask.choices.length || first?.do !== 't.add' || !adds.every((a) => a.do === 't.add' && a.text === first.text)) return null;
  if (said.part && !said.timed && !said.dated) {
    // 问“上午还是下午”，他说“下午”
    const zone = ctx.person.timezone;
    const half = said.part === 'am' ? 'am' : 'pm';
    const fits = adds.filter((a) => a.do === 't.add' && (localOf(a.remindAt!, zone).time < '12:00' ? 'am' : 'pm') === half);
    if (fits.length === 1 && adds.length === 2) return plan({ ...fits[0], ask: ask.id } as TodoAction);
  }
  return make(ctx, first.text, said, now, ask.id);
}

/** “改成六点”“改到后天” */
function changeTime(ctx: Ctx, item: Item, said: Said, now: number): Plan | null {
  const zone = ctx.person.timezone;
  const set = (x: Scheduled) => setOf(item, 'time', { ...x.timing }, x.guessed);
  const r = repeatOf(item);
  const [only] = said.options;
  if (only.repeat) {
    // 只改了规律没说几点，还是原来的时间
    const old = localOf(item.occurrenceAt ?? now, zone).time;
    return settle(ctx, said.options.map((o) => ({ ...o, time: o.time ?? old })), now, set);
  }
  // 重复的只说了哪天，说不准是改一次还是以后都改
  if (r) {
    if (said.dated || !said.timed) return null;
    const time = likeBefore(said, r.repeat.time) ?? only.time!;
    return settle(ctx, [{ date: r.repeat.from, time, repeat: { ...r.repeat, monthDay: r.anchorDay ?? undefined } }], now, set);
  }
  const old = item.remindAt ?? item.occurrenceAt;
  if (old === null || only.inMinutes) return settle(ctx, said.options, now, set);
  const before = localOf(old, zone);
  if (said.timed) {
    const time = likeBefore(said, before.time);
    if (!said.dated && old > now) return settle(ctx, [{ date: before.date, time: time ?? only.time }], now, set);
    return settle(ctx, time && said.options.length > 1 ? [...new Set(said.options.map((o) => o.date))].map((date) => ({ date, time })) : said.options, now, set);
  }
  // 只说了“下午”的用下午的默认时间，只说了哪天的照原来的几点
  return settle(ctx, said.part ? said.options : said.options.map((o) => ({ ...o, time: before.time })), now, set);
}

/** 没说上午下午时，和原来的同半天。“下午三点”改成“六点”是下午六点 */
function likeBefore({ vague }: Said, before: string): string | null {
  if (!vague) return null;
  const pm = before >= '12:00' || vague.hour < 6;
  const hour = vague.hour === 12 ? 12 : (vague.hour % 12) + (pm ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${String(vague.minute).padStart(2, '0')}`;
}

function addEn(text: string, zone: string, now: number): Plan | null {
  const m = /^(?:please |can you )?remind me (.+)$/i.exec(text) ?? /^(.+?),? remind me (.+)$/i.exec(text);
  if (!m) return null;
  const body = m.length > 2 && m[2] ? `${m[1]} ${m[2]}` : m[1];
  const found = splitEn(body, zone, now);
  const what = found?.text.trim().replace(/^to /i, '').trim();
  if (!found || !what || /[\n,.;?!]|\b(?:before|until|every|tomorrow|today|tonight|and then|if|unless|except|at \d|in \d|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(what)) return null;
  const made = schedule(found.when, zone, now);
  return typeof made === 'string' ? (made === 'past' ? say('That time has already passed. Please say it again with a later time.') : null) : plan(addOf(what, made));
}

