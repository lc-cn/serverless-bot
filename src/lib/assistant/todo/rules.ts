import { latestAsk } from '../asks';
import type { Item } from '../items';
import type { Ctx } from '../registry';
import { eventKey, type Action, type Plan } from '../turns';
import { allFresh, sameWords, calledOf, freshCalled, justSetOf, lastOf, lastTurnAt, openTodos, quotedIn, searchItems, type Todo } from './find';
import { BUTTON, clip, MARK, nameButtons, namesOf, setOf, type Known, type TodoAction } from './actions';
import { clearEn, isSpoken, plainTimes, rangeEn, readSpanEn, readWhenEn, splitEn } from './en';
import { repeatOf, type Repeating } from './repeat';
import { doneChange, isPending, isUncalled, laterChange, nagChange, putOff, schedule, tomorrowOf, type Scheduled, type When } from './timing';
import { addDays, atLocal, HOUR, localOf, makeTime, MINUTE, sayClock, sayDate, sayTime } from './time';
import { hintPart, readSpan, readWhen, type Said } from './zh';

/** 不经过 AI 的常见说法。整句每个字都认得才算，别的返回 null */

export const plan = (...actions: TodoAction[]): Plan => ({ actions: actions as unknown as Action[] });
export const addOf = (text: string, { timing, guessed }: Scheduled, more: { ask?: string; known?: Known } = {}): TodoAction => ({ do: 't.add', text: clip(text), ...timing, ...(guessed ? { guessed } : {}), ...more });

export const LEAD = /^(?:(?:你|请|麻烦你?|帮我|帮忙|给我|到时候?|记得|别忘了|不要忘了|嗯+|那|好的|好)[\s,，]*)*/;
/** “帮我设个闹钟，明天早上六点”“明早七点的闹钟” */
const SET = /^(?:设置?|定|订|加|上)(?:个|一个|一下)?(?:闹钟|闹铃|提醒)[\s,，:：]*|^(?:提醒|闹钟)[:：]\s*/;
const SET_ONE = /^(?:设|定|订|加|上)(?:个|一个)(?=.*(?:闹钟|闹铃|提醒)$)/;
const SET_END = /[\s,，]*的?(?:闹钟|闹铃)$/;
const SET_ONE_END = /[\s,，]*的?(?:闹钟|闹铃|提醒)$/;
/** 客气话 */
const POLITE = /(?:[\s,，。.!！~～]+(?:谢谢(?:你|您|啦|了)?|麻烦(?:你|您)?了|拜托了?|thanks|thank you|please)|[\s,，。.!！~～]*(?:好吗|好不好|可以吗|可以不|行吗|行不行|行不))[\s。.!！?？~～]*$/i;
export const CALL = /^(?:再)?(?:(?:提醒|叫|喊|通知|催)(?:一下|一声)?我(?:一下|一声)?|提醒我?一下|叫醒我)/;
const CALL_END = /[\s,，]*(?:记得|要|再)?(?:提醒|叫|喊|通知)(?:一下|一声)?我(?:一下|一声)?$/;
/** 要做的事里有这些字，就可能还有别的意思：时间、条件、第二件事。替别人设的也不认 */
const UNSURE =
  /[\n,，。；;.!！?？前后]|早起|早睡|早点|晚点|(?:这个?|同一?个?)时[候间]|提前|之前|以前|为止|直到|截止|\d\s*[点:：]\s*\d?|[一二两三四五六七八九十]点|每|别|甭|勿|早上|上午|中午|下午|傍晚|晚上|夜里|半夜|凌晨|(?:[一二两三四五六七八九十几\d]|半)个?[次遍回顿天周]|再(?:叫|提醒|催|过)|别催|催|今天|明天|后天|今晚|明早|明晚|昨天|[周期][一二三四五六日天末]|星期|礼拜|\d\s*[号日月]|[一二三四五六七八九十][号月]|分钟|小时|钟头|天[后前]|如果|要是|的时候|然后|还有|同时|不|没|取消|改成|改到|算了|提醒我|叫我|(?:吗|呢|么|没有|什么)$/;
const OTHERS = /^(?:们|[男女](?:朋友|友)|[室舍]友|同学|婆婆|公公|岳[父母]|对象|[叔舅姑姨伯]|(?:老?[爸妈]|爷|奶|姥|外[公婆]|老[婆公板师]|[儿孙][子女]|女儿|[弟哥姐妹]|家人|家里|朋友|同事|孩子|宝宝|的))/;
export const QUESTION = /(?:吗|呢|么|没有|什么|多少|几)[?？]?$|[?？]$/;

/** “每晚都睡不好”“每早六点就醒了”是在聊天，不是要提醒 */
export const CHAT = /^(?:都|就|也|很|太|才|在|是|有)|[不没几真累烦困难]|多少|怎么|好(?!好)|了$/;

export const tidy = (text: string) => text.replace(/^[\s,，:：]+/, '').replace(/^(?:记得|别忘了|该|要)(?=.)/, '').replace(/[\s。.!！~～]+$/, '').replace(/(?<=[^酒网贴水清茶冰])[吧哦啊哈]$/, '').replace(/(?<=[^花借])呗$/, '');
/** mine：前面紧挨着“提醒我” */
export const clear = (text: string, mine = false) => !UNSURE.test(text) && !(mine && OTHERS.test(text) && !/^[^买订送过]+(?:生日|纪念日|忌日)$/.test(text));

const DONE = /^我?(?:已经)?都?(?:好了|完成了|(?:做|弄|办|搞|处理|吃|喝|打|交|写|买)(?:完|好|定)(?:成)?了|(?:做|吃|喝|打|交|买|办|拿|取|还|付|发|寄|写|关|收|签)(?:过)?了)(?:啦)?$|^(?:搞定|完成|已完成|做完|done|finished|did it|(?:it|that)(?:'|’)?s done|i(?:'|’)?m done|(?:i )?(?:did|finished) (?:it|that))$/i;
const ALL_DONE = /^(?:全|全部|都)(?:好了|(?:做|弄|办|搞)(?:完|好|定)(?:成)?了)$|^all done$/i;
const HOUR_LATER = /^(?:晚|过|再过|晚个|推迟)一?个?(?:小时|钟头)(?:再(?:说|叫我|提醒我))?$|^晚点(?:儿)?(?:再)?(?:说|叫我|提醒我)?$|^(?:等会儿?|待会儿?|过会儿?|等一下)(?:再)?(?:说|叫我|提醒我)?$|^(?:in 1 hour|later|snooze)$/i;
/** 按现在的几点 */
const SAME_TIME = /^明天的?(?:这个?时候|这个?时间|同一时间)(?:再)?(?:说|叫我|提醒我)$/;
const TOMORROW = /^明天(?:再说|再叫我|再提醒我)$|^(?:remind me (?:again )?)?tomorrow$/i;
const STOP = /^(?:这条|这个|那条|那个|刚才那[条个])?(?:别|不要|不用)(?:再|老)?催(?:了|我|我了)?$|^stop nudging$/i;
const KEEP_ON = /^(?:这条|这个|那条|那个|刚才那[条个])?(?:要)?一直催(?:我)?(?:到(?:我)?(?:做完|完成|做好)(?:为止)?)?$|^keep nudging(?: me)?(?: until (?:it.?s )?done)?$/i;
const DROP = /^(?:把)?(?:刚才|刚刚|刚|上面)?(?:设)?(?:的)?(?:这|那|上一)?[个条件]?(?:提醒)?(?:不要了|不用了|取消(?:掉|了)?|删掉|删了)吧?$|^(?:算了|不对|错了)[\s,，]*(?:不要了?|不用了|不设了|取消(?:掉|了)?(?:吧)?|删掉|删了)$|^(?:cancel|delete|remove)(?: (?:that|it|this|that one|this one|the last one|(?:that|this|the last) reminder))?$/i;
/** 没在问他什么的时候，这些说的不是提醒 */
export const NEVER_MIND = /^(?:算了|不设了|不用设了|never ?mind)$/i;
const DROP_NAMED = /^(?:取消|删掉|删除|去掉|停掉)(?:掉)?(.{2,20}?)(?:的?提醒|那个|那条)?吧?$|^(?:把)?(.{2,20}?)(?:的?提醒|那个|那条)?(?:不要了|不用提醒(?:我)?了|不用叫(?:我)?了|取消(?:掉|了)?|删掉|删了|去掉|停掉)吧?$|^(?:cancel|delete|remove)(?: the| my)? (.{2,40}?)(?: reminders?)?$|^stop(?: the| my)? (.{2,40}?) reminders?$/i;
const DROP_ALL = /^(?:把)?(?:取消|删掉|删除|去掉|停掉|关掉|停止|清空)(?:掉)?(?:所有|全部)的?提醒吧?$|^(?:把)?(?:所有|全部)的?提醒(?:都|全)?(?:取消|删|停|关|去|清空)(?:除|掉|了)*吧?$|^(?:cancel|delete|remove|stop|turn off|clear) (?:all|every)(?: of)?(?: my| the)?(?: reminders?)?$/i;
const DONE_NAMED = /^(.{2,20}?)(?:我)?(?:已经)?(?:做完|搞定|完成|弄好|办好|办完)了$|^(?:i(?:'|’)?m |i am )?(?:done with|finished)(?: the)? (.{2,40})$|^(.{2,40}?)(?: is|’s|'s)? (?:done|finished)$/i;
/** “开会还没做完了”“先别删了”说的是反话 */
const NEGATED = /没|别|不|未|还|先|快|可能|应该|要是|如果|万一|今天|明天|后天|\b(?:not|never|almost|nearly|half|if|when|once|until|after)\b|n.t\b|^(?:is|are|was|were|did|does|has|will|get|it|that)\b/i;
/** “好的”不等于做完了 */
const GOT_IT = /^(?:好的|好|知道了|收到|嗯+|ok|okay|got it)$/i;
const SHIFT = /^(?:把)?(?:它|这个|那个|这条|那条)?()(推迟|延后|往后推|往后挪|晚|提前|早)(.{2,8}?)(?:再(?:叫|提醒)我|叫我|提醒我)?吧?$/;
const SHIFT_NAMED = /^(?:把)?(.{2,20}?)(推迟|延后|提前)(.{2,8}?)吧?$/;
/** 英文的：snooze 10 minutes、push it back an hour、10 minutes earlier */
const SHIFT_EN = /^(?:snooze|delay|postpone|push)(?: (?:it|that|this))?(?: back)?(?: (?:by|for))? (.+)$|^(?:(?:remind|call) me |(?:make|move|push) (?:it|that|this) )?(.+?) (later|earlier|before|early)$/i;
const LIST = /^(?:我|看看|看一?下|查一?下|列一?下|都)*(今天|明天|后天|这周|本周|下周)?(?:我)?(?:还)?(?:都)?(?:有|要做)?(?:什么|哪些|啥)?(?:的)?(?:事(?:情|儿)?|提醒|安排|要做的(?:事)?|待办|没做完的|没做的)(?:要做|没做|没做完)?(?:吗|呢|啊|没有?)?$|^(今天|明天|后天|这周|本周|下周)(?:我)?(?:还)?(?:要|得)?(?:做|干)(?:什么|啥|哪些)(?:事)?$|^(?:都)?列(?:一下|出来)(?:看看)?$|^(?:what(?:'|’)?s left|what do i have(?: to do)?|(?:show |list |see )?(?:me )?(?:all )?(?:of )?(?:my |the )?(?:reminders|to-?dos?|to-?do list))(?: (?:for )?(today|tonight|tomorrow|this week|next week))?$|^what(?:'|’)?s (?:on |due )?(?:for )?(today|tomorrow|this week|next week)$/i;
const ASKS = /吗$|没有?$|什么|哪些|啥|看|查|列|提醒$|待办$|要做的|没做/;
const CHANGE = /^(?:把)?(?:刚才|刚刚)?(?:这|那)?[个条件]?(?:提醒)?(?:时间)?(?:改成|改到|换成|换到|挪到|推迟到|提前到)|^(?:no,? |sorry,? |actually,? )?(?:change|move|make|set|switch|push|reschedule) (?:it|that|this)(?: reminder)?(?: back)?(?: to| for)? (?=.)|^(?:no,? |sorry,? |actually,? )(?:i mean |i meant |make it )?(?=.)/i;
const CHANGE_NAMED = /^把?(.{2,20}?)(?:的时间|的提醒)?(?:改成|改到|换到|挪到|推迟到|提前到)|^(?:change|move|reschedule|push)(?: the| my)? (.{2,40}?)(?: reminder)? (?:to|for) (?=.)/i;
const FIX = /^(?:不对|错了|说错了)[,，\s]*(?:是|应该是|要|改成|改到|换成)?(?=.)/;
/** 记东西，由 notes 管 */
const NOTE = /^(?:请)?(?:帮我)?(?:记一?下|记住|记着|记录)/;

/** 去掉客气话和末尾的标点 */
export function trimSaid(said: string): { text: string; asked: boolean } {
  const whole = said
    .trim()
    .replace(/[０-９]/g, (x) => String.fromCharCode(x.charCodeAt(0) - 0xfee0))
    .replace(POLITE, '');
  return { text: whole.replace(/[\s。.!！~～?？]+$/, ''), asked: QUESTION.test(whole) };
}

export async function readTodo(ctx: Ctx): Promise<Plan | null> {
  const { person, zh, event } = ctx;
  const zone = person.timezone;
  const now = Date.now();
  const { text, asked } = trimSaid(ctx.text);
  if (!text || NOTE.test(text)) return null;

  const items = await openTodos(person.id);
  const ours = ctx.quoted?.ours ? ctx.quoted.text : null;
  const quoted = ours === null ? [] : quotedIn(items, ours);
  // 引用的那条已经做完、删掉了，不能算到别的头上
  const called = () => (ours === null ? freshCalled(items, now) : quoted);
  const last = async () => (ours === null ? lastOf(person.id, items, eventKey(event.id), now, true) : quoted);
  /** 上一句刚设、刚改的，还没叫过 */
  const justSet = async (): Promise<Todo[]> => (ours === null ? justSetOf(person.id, items, eventKey(event.id), now) : []);
  const done = (x: Item) => setOf(x, 'done', doneChange(x, zone, now));

  // 名字按钮：✓ 吃药
  if (text.startsWith(MARK.trim())) {
    const fresh = allFresh(items, now);
    // 按钮是和当时那几件一起取的名，同名的带不带时间不一定
    const mine = fresh.filter((x) => namesOf(x, zh, zone).some((y) => `${MARK}${y}` === text));
    return mine.length > 1 ? pick(zh ? '哪件做完了？' : 'Which one is done?', mine, zh, zone, done) : mine.length ? plan(done(mine[0])) : null;
  }
  if (!asked && (ALL_DONE.test(text) || DONE.test(text))) {
    const all = ALL_DONE.test(text);
    const mine = all && ours === null ? allFresh(items, now) : called();
    // 刚叫的是“开会”，他说“吃了”，说的多半是别的那件
    const verb = /^我?(?:已经)?都?([吃喝打交写买拿取还付发寄关收签])/.exec(text)?.[1];
    const others = verb && ours === null && !mine.some((x) => x.text?.includes(verb)) ? items.filter((x) => x.text?.includes(verb)) : [];
    if (others.length) return pick(zh ? '哪件做完了？' : 'Which one is done?', [...mine, ...others], zh, zone, done);
    // 一起叫的有好几件，“吃了”只对得上其中一件
    const fit = verb && ours === null && !all ? mine.filter((x) => x.text?.includes(verb)) : [];
    if (fit.length === 1) return plan(done(fit[0]));
    if (!mine.length) return isButton(text) ? say(zh ? '现在没有在等你做完的。提前做完的，说一下是哪件，比如“开会做完了”。' : 'Nothing is waiting right now. If you finished something early, mark it done on the website.') : null;
    return mine.length === 1 || all ? plan(...mine.map(done)) : pick(zh ? '哪件做完了？' : 'Which one is done?', mine, zh, zone, done);
  }
  if (!asked && SAME_TIME.test(text)) {
    const mine = called();
    return mine.length ? plan(...mine.map((x) => setOf(x, 'later', putOff(x, zone, now, 24 * HOUR)))) : null;
  }
  if (!asked && (HOUR_LATER.test(text) || TOMORROW.test(text))) {
    const shifts = readSpan(SHIFT.exec(text)?.[3] ?? '') !== null;
    // “推迟一小时”说的是刚设的那条时，往下走。有在叫的时，“晚一小时”当成按了按钮
    const fresh = shifts && !(isButton(text) && called().length) ? await justSet() : [];
    const mine = fresh.length ? [] : called();
    if (!mine.length && !fresh.length) return isButton(text) ? say(zh ? '现在没有在叫你的。' : 'Nothing is calling you right now.') : null;
    if (mine.length) return plan(...mine.map((x) => setOf(x, 'later', TOMORROW.test(text) && isPending(x, now) ? laterChange(x, tomorrowOf(x, zone, now), zone, now) : putOff(x, zone, now, TOMORROW.test(text) ? 24 * HOUR : HOUR))));
  }
  if (!asked && (STOP.test(text) || KEEP_ON.test(text))) {
    const mine = await last();
    return mine.length ? plan(...mine.map((x) => setOf(x, 'nag', nagChange(x, STOP.test(text) ? 'off' : 'on', zone, now)))) : null;
  }

  // 正在问他什么时候叫：说的是还没设的这件，不是以前的哪条
  const open = ours === null ? await openAsk(ctx, items, now) : null;
  if (!asked && (DROP.test(text) || NEVER_MIND.test(text))) {
    if (open) return plan({ do: 't.keep', ask: open.id });
    const mine = NEVER_MIND.test(text) ? [] : await last();
    return mine.length ? askDrop(mine, zh, zone, mine.length === 1 && !repeatOf(mine[0])) : null;
  }
  if (!asked && DROP_ALL.test(text)) return items.length ? askDropAll(items, zh, zone) : say(zh ? '现在没有设着的提醒。' : 'You have no reminders set.');
  const listed = LIST.exec(text);
  if (listed && (ASKS.test(text) || !zh)) {
    const { date } = localOf(now, zone);
    return plan({ do: 't.list', ...(zh ? rangeOf(listed[1] ?? listed[2], date) : rangeEn(listed[3] ?? listed[4], date)) });
  }

  const moved = asked ? null : (CHANGE.exec(text) ?? FIX.exec(text) ?? CHANGE_NAMED.exec(text));
  if (moved) {
    const rest = text.slice(moved[0].length);
    const said = zh ? readWhen(hintPart(rest), zone, now) : readWhenEn(rest, zone, now);
    if (said && (!zh || !leftover(hintPart(rest).slice(said.length)))) {
      const name = moved[1] ?? moved[2];
      if (open && !name) return answerAsk(ctx, open, said, now);
      const mine = name ? searchItems(items, name, true) : await last();
      return mine.length === 1 ? changeTime(ctx, mine[0], said, now) : null;
    }
    if (!FIX.test(text) && !shiftOf(text)) return null;
  }
  const shift = asked ? null : shiftOf(text);
  if (shift) {
    const { name, early, span } = shift;
    const mine = name ? searchItems(items, name, true) : ours === null && !early && called().length && !(await justSet()).length ? called() : await last();
    // 提前叫过的没有意义
    if (mine.length !== 1 || (early && isPending(mine[0], now))) return null;
    const by = (early ? -1 : 1) * span * MINUTE;
    const r = repeatOf(mine[0]);
    // 刚设好的重复，说的是以后都挪；别的说不准是只挪一次还是以后都挪
    if (r && !isPending(mine[0], now)) return (await justSet()).includes(mine[0]) ? shiftRepeat(ctx, mine[0], r, by, now) : null;
    // 已经推迟过、还没到的，从推迟到的那个时间算
    const [x] = mine;
    const put = isPending(x, now) && x.nagCount === 0 && x.remindAt !== null && x.remindAt > now && x.remindAt !== x.nextAt;
    const change = put ? laterChange(x, x.remindAt! + by, zone, now) : putOff(x, zone, now, by);
    return (change.remindAt ?? 0) <= now ? say(tooLate(zh)) : plan(setOf(mine[0], isPending(mine[0], now) ? 'later' : 'time', change));
  }
  if (asked) return null;
  const add = zh ? await addZh(ctx, text, now, items, open) : await addEn(ctx, text, now, items, open);
  if (add) return add;

  const named = (re: RegExp) => {
    const m = re.exec(text);
    const words = m?.slice(1).find((x) => x !== undefined);
    if (!words || NEGATED.test(words)) return [];
    // “早上吃药”：同名的几件里，说的是早上那件
    const part = /^(?:每天)?(早上|早晨|上午|中午|下午|傍晚|晚上|夜里)的?(.{2,})$/.exec(words);
    const [from, to] = part ? PARTS[part[1]] : [0, 24];
    const then = part ? searchItems(items, part[2], true).filter((x) => x.occurrenceAt !== null && inPart(Number(localOf(x.occurrenceAt, zone).time.slice(0, 2)), from, to)) : [];
    return then.length ? then : searchItems(items, words, true);
  };
  const finished = named(DONE_NAMED);
  // the milk is finished 也可能是喝完了：还没叫过、名字又只对上一部分的，先问
  if (!zh && finished.length === 1 && !isPending(finished[0], now) && !sameWords(finished[0].text, text)) return askDone(finished[0], done(finished[0]), zh);
  if (finished.length) return finished.length === 1 ? plan(done(finished[0])) : pick(zh ? '哪件做完了？' : 'Which one is done?', finished, zh, zone, done);
  const dropped = named(DROP_NAMED);
  if (dropped.length) return askDrop(dropped, zh, zone, dropped.length === 1 && !repeatOf(dropped[0]));
  if (GOT_IT.test(text) && called().length) return say(zh ? '好。做完了说一声“做完了”，我就不再叫。' : 'OK. Say “done” when it is done and I will stop.');
  return null;
}

const PARTS: Record<string, [number, number]> = { 早上: [4, 11], 早晨: [4, 11], 上午: [6, 12], 中午: [11, 14], 下午: [12, 19], 傍晚: [16, 20], 晚上: [17, 24], 夜里: [20, 28] };
const inPart = (hour: number, from: number, to: number) => (hour >= from && hour < to) || hour + 24 < to;

const tooLate = (zh: boolean) => (zh ? '这个时间已经过了。要什么时候叫你？请把整句再说一遍。' : 'That time has already passed. Please say the whole thing again with a later time.');
/** 时间后面还剩了别的话。“改成四点吧”里的“吧”不算 */
const leftover = (rest: string) => rest.replace(/^[\s,，]*(?:再?(?:叫|提醒)我)?[吧哦啊呀]?$/, '');

/** sure 时直接删。重复的、有几件的都要他点一下 */
export function askDrop(items: Item[], zh: boolean, zone: string, sure: boolean): Plan {
  if (sure) return plan(dropOf(items[0], zh));
  if (items.length > 1) return pick(zh ? '删掉哪一件？' : 'Which one should I delete?', items, zh, zone, (x) => dropOf(x, zh));
  const [item] = items;
  const name = item.text ?? (zh ? '这条提醒' : 'this reminder');
  const again = repeatOf(item) ? (zh ? '以后都不再叫了。' : 'It will stop repeating.') : '';
  const choices = [{ text: zh ? '删掉' : 'Delete', actions: [dropOf(item, zh)] }, { text: zh ? '留着' : 'Keep', actions: [{ do: 't.keep' }] }] as { text: string; actions: Action[] }[];
  return plan({ do: 't.ask', say: zh ? `要删掉“${name}”吗？${again}` : `Delete “${name}”? ${again}`.trim(), choices });
}

const isButton = (text: string) => Object.values(BUTTON).some((b) => b.zh === text || b.en === text);
export const say = (text: string): Plan => ({ actions: [], say: text });
export const dropOf = (item: Item, zh: boolean): TodoAction => ({ do: 't.drop', id: item.id, text: item.text ?? (zh ? '那条提醒' : 'that reminder') });

/** 是不是做完了 */
export const askDone = (item: Item, done: TodoAction, zh: boolean): Plan =>
  plan({ do: 't.ask', say: zh ? `“${item.text}”做完了吗？` : `Is “${item.text}” done?`, choices: [{ text: zh ? '做完了' : 'Yes, done', actions: [done] as unknown as Action[] }, { text: zh ? '还没' : 'Not yet', actions: [{ do: 't.keep' }] }] });

function askDropAll(items: Item[], zh: boolean, zone: string): Plan {
  const n = items.length;
  if (n === 1) return askDrop(items, zh, zone, false);
  const choices = [{ text: zh ? '全部删掉' : 'Delete all', actions: [{ do: 't.clear', ids: items.map((x) => x.id) }] }, { text: zh ? '留着' : 'Keep', actions: [{ do: 't.keep' }] }];
  return plan({ do: 't.ask', say: zh ? `要把 ${n} 件提醒全部删掉吗？删了找不回来。` : `Delete all ${n} reminders? They cannot be brought back.`, choices });
}

/** 推迟、提前多久，说的是哪件。返回的是分钟 */
function shiftOf(text: string): { name?: string; early: boolean; span: number } | null {
  for (const m of [SHIFT, SHIFT_NAMED].map((re) => re.exec(text))) {
    const span = m && readSpan(m[3]);
    if (span) return { name: m[1], early: /提前|早/.test(m[2]), span };
  }
  const m = SHIFT_EN.exec(text);
  const span = m && readSpanEn(m[1] ?? m[2]);
  return span ? { early: m[3] !== undefined && !/later/i.test(m[3]), span } : null;
}

/** 以后都挪。挪到前一天、后一天的不做 */
function shiftRepeat(ctx: Ctx, item: Item, { repeat, anchorDay }: Repeating, by: number, now: number): Plan | null {
  const [hour, minute] = repeat.time.split(':').map(Number);
  const at = hour * 60 + minute + by / MINUTE;
  if (at < 0 || at >= 24 * 60) return null;
  return settle(ctx, [{ date: repeat.from, time: makeTime(Math.floor(at / 60), at % 60), repeat: { ...repeat, monthDay: anchorDay ?? undefined } }], now, (x) => setOf(item, 'time', x.timing));
}

/** 几件里挑一件 */
export function pick(question: string, items: Item[], zh: boolean, zone: string, make: (item: Item) => TodoAction): Plan {
  const shown = items.slice(0, 6);
  const names = nameButtons(shown, zh, zone);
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
export function settle(ctx: Pick<Ctx, 'zh' | 'person'>, options: When[], now: number, make: (found: Scheduled, several: boolean) => TodoAction): Plan | null {
  const { zh } = ctx;
  const zone = ctx.person.timezone;
  const tried = options.map((w) => schedule(w, zone, now));
  const good = tried.filter((x): x is Scheduled => typeof x !== 'string');
  if (good.length === 1) return plan(make(good[0], false));
  if (good.length > 1) {
    const all = good.map((x) => x.timing.remindAt);
    const choices = good.slice(0, 6).map((x) => ({ text: x.timing.repeat ? sayClock(localOf(x.timing.remindAt, zone).time, zh) : sayWhenShort(x.timing.remindAt, all, zone, now, zh), actions: [make(x, true)] as unknown as Action[] }));
    return plan({ do: 't.ask', say: zh ? '是哪个时间？' : 'Which time do you mean?', choices });
  }
  return tried.every((x) => x === 'past') ? say(tooLate(zh)) : null;
}

/** 按钮上的时间尽量短：同一天的只写几点 */
function sayWhenShort(at: number, all: number[], zone: string, now: number, zh: boolean): string {
  const { date, time } = localOf(at, zone);
  const clock = sayClock(time, zh);
  if (all.every((x) => localOf(x, zone).date === date)) return clock;
  const today = localOf(now, zone).date;
  const near = (zh ? ['今天', '明天', '后天'] : ['Today', 'Tomorrow'])[[0, 1, 2].findIndex((n) => addDays(today, n) === date)];
  return zh ? `${near ?? sayDate(date, today, true).split(' ')[0]}${clock}` : `${near ?? sayDate(date, today, false)} ${clock}`;
}

export async function addZh(ctx: Ctx, text: string, now: number, items: Todo[], open: Open | null): Promise<Plan | null> {
  const zone = ctx.person.timezone;
  const lead = text.slice(LEAD.exec(text)![0].length);
  const plain = (SET.test(lead) || SET_ONE.test(lead) ? null : timeFirst(lead, zone, now)) ?? lead;
  const one = SET_ONE.test(plain);
  const set = (SET.exec(plain) ?? SET_ONE.exec(plain))?.[0].length ?? 0;
  const alarm = set > 0 || (SET_END.test(plain) && !/什么|哪些/.test(plain));
  const body = hintPart(alarm ? plain.slice(set).replace(one ? SET_ONE_END : SET_END, '') : plain);
  const first = readWhen(body, zone, now);
  if (first) {
    const rest = body.slice(first.length).replace(/^[\s,，]+/, '');
    if (!leftover(rest.replace(/^的$/, '')) && !CALL.test(rest) && !alarm) {
      if (open) return answerAsk(ctx, open, first, now);
      // 刚叫过，他说“半小时后”
      return first.relative ? settleLater(ctx, freshCalled(items, now), first, now) : null;
    }
    const call = CALL.exec(rest);
    if (call || alarm) {
      const what = tidy(call ? rest.slice(call[0].length) : rest.replace(/^的/, ''));
      
      const again = call?.[0].startsWith('再') ?? false;
      if (!what && !alarm) {
        // “20 分钟后再叫我”：正在叫的那件晚点再叫
        const mine = first.relative || again ? freshCalled(items, now) : [];
        if (mine.length) return settleLater(ctx, mine, first, now);
        if (again) return null;
      }
      return what && !clear(what, Boolean(call)) ? null : make(ctx, what || (call?.[0] === '叫醒我' ? '起床' : '时间到了'), first, now);
    }
    const end = CALL_END.exec(rest);
    if (end) {
      const what = tidy(rest.slice(0, end.index));
      return what && clear(what) ? make(ctx, what, first, now) : null;
    }
    // “每月 10 号还信用卡”：没说提醒也听得懂；只说一次的说不准是不是要提醒
    const what = tidy(rest);
    return first.options[0].repeat && what.length >= 2 && clear(what) && !QUESTION.test(what) && !CHAT.test(what) ? make(ctx, what, first, now) : null;
  }
  const call = CALL.exec(body);
  if (!call || /^再/.test(call[0])) return null;
  const rest = body.slice(call[0].length).replace(/^[\s,，]+/, '');
  const said = readWhen(rest, zone, now);
  const what = tidy(said ? rest.slice(said.length) : rest);
  if (!what || !clear(what, true)) return null;
  // “叫我小王就行”说的不是提醒
  return said ? make(ctx, what, said, now) : call[0].includes('提醒') ? askTime(ctx, what, now) : null;
}

/** “提醒我开会，明天下午三点”“每天背单词 晚上十点叫我”：把后面的时间挪到前面。本来就在前面的返回 null */
export function timeFirst(text: string, zone: string, now: number): string | null {
  const call = CALL.exec(text);
  const end = call ? null : CALL_END.exec(text);
  const body = text.slice(call?.[0].length ?? 0, end?.index).replace(/^[\s,，]+/, '');
  const head = readWhen(body, zone, now);
  const from = (head?.length ?? 0) + 1;
  for (let i = from; i < body.length; i++) {
    const tail = readWhen(body.slice(i), zone, now);
    if (!tail || tail.length !== body.length - i) continue;
    const what = tidy(body.slice(head?.length ?? 0, i).replace(/[\s,，]+$/, '').replace(/[\s,，]*(?:(?<=[\s,，])时间[在是]?|[在于])$/, ''));
    // “加班到十点”“会议是下午三点”说的不是叫他的时间
    if (/(?<![签报收])到$|[至从是]$/.test(what)) return null;
    // “订周五”“抢明天十点”：时间可能是要做的事里的。只有哪天、又没隔开的也说不准
    if (what.length < 2 || (!tail.timed && !/[\s,，]$/.test(body.slice(0, i)))) return null;
    const first = body.slice(0, head?.length ?? 0);
    const last = body.slice(i);
    if (head && (head.timed === tail.timed || head.dated === tail.dated)) return null;
    const time = head?.timed ? `${last}${first}` : `${first}${last}`;
    return call ? `${time}${call[0]}${what}` : `${time}${what}${end?.[0] ?? ''}`;
  }
  return null;
}

const settleLater = (ctx: Ctx, mine: Item[], said: Said, now: number): Plan | null => {
  const found = said.options.length === 1 ? schedule(said.options[0], ctx.person.timezone, now) : 'bad';
  if (!mine.length || typeof found === 'string' || found.timing.repeat) return null;
  const { zh, person: { timezone: zone } } = ctx;
  const sooner = mine.find((x) => x.nextAt !== null && x.nextAt < found.timing.remindAt);
  // 重复的在那之前就会再叫，挪不过去
  if (sooner) return say(zh ? `“${sooner.text}”${sayTime(sooner.nextAt!, zone, now, true)}就会再叫，所以没有改。想另外叫一次，请连事情一起说，比如“明天下午五点提醒我${sooner.text}”。` : `“${sooner.text}” will already call you ${sayTime(sooner.nextAt!, zone, now, false)}, so nothing changed. For an extra reminder, say what it is for, such as “remind me to ${sooner.text} tomorrow at 5pm”.`);
  return plan(...mine.map((x) => setOf(x, 'later', laterChange(x, found.timing.remindAt, ctx.person.timezone, now))));
};

const distinct = (list: (string | undefined)[]) => [...new Set(list.filter((x): x is string => x !== undefined))];

function make(ctx: Ctx, what: string, said: Pick<Said, 'options' | 'timed'>, now: number, ask?: string): Plan | null {
  const zone = ctx.person.timezone;
  const today = localOf(now, zone).date;
  const { options, timed } = said;
  // “今天提醒我交电费”，九点已经过了
  if (!timed && options.every((o) => (o.date ?? today) === today && schedule({ ...o, date: today }, zone, now) === 'past')) return askTime(ctx, what, now, today);
  const known: Known = { dates: distinct(options.map((o) => o.date)), times: distinct(options.map((o) => o.time)), ...(options[0].repeat ? { repeat: options[0].repeat } : {}) };
  // 只有出按钮问的时候才要记着
  return settle(ctx, options, now, (x, several) => addOf(what, { ...x, guessed: x.guessed || !timed }, { ...(ask ? { ask } : {}), ...(several ? { known } : {}) }));
}

/** 没说什么时候：给几个现成的，也可以自己说 */
function askTime({ zh, person: { timezone: zone } }: Ctx, what: string, now: number, only?: string): Plan {
  const { date, time } = localOf(now, zone);
  const soon = Math.ceil((now + 30 * MINUTE) / HOUR) * HOUR;
  const times = [soon, atLocal(date, '20:00', zone)!, ...(only ? [] : [atLocal(addDays(date, 1), '09:00', zone)!])].filter((at, i) => i === 0 || at > soon);
  const label = (at: number) => {
    const on = localOf(at, zone);
    const day = on.date === date ? '' : time < '05:00' || !zh ? (zh ? '明天' : 'Tomorrow ') : '明';
    return `${day}${sayClock(on.time, zh)}`.replace('明早上', '明早');
  };
  const known: Known = { dates: only ? [only] : [], times: [] };
  return plan({
    do: 't.ask',
    say: zh ? `什么时候叫你：${what}？点一个，或者直接说时间，比如“下午三点”。` : `When should I remind you: ${what}? Pick one, or tell me a time such as “at 3pm”.`,
    choices: times.map((at) => ({ text: label(at), actions: [addOf(what, { timing: { repeat: null, anchorDay: null, occurrenceAt: at, remindAt: at, nextAt: null, nagCount: 0 }, guessed: false }, { known })] as unknown as Action[] })),
  });
}

/** 我们刚问了什么时候叫，还没答 */
type Open = { id: string; adds: Extract<TodoAction, { do: 't.add' }>[] };
async function openAsk(ctx: Ctx, items: Todo[], now: number): Promise<Open | null> {
  const ask = await latestAsk(ctx.person.id);
  if (!ask || ask.used || now - ask.createdAt > HOUR) return null;
  // 问完以后他又说过别的，或者又叫过他，现在说的就不是这一问
  const [turn, call] = await Promise.all([lastTurnAt(ctx.person.id, eventKey(ctx.event.id)), calledOf(items, now)]);
  if (turn > ask.createdAt || call.some((x) => (x.calledAt ?? 0) > ask.createdAt)) return null;
  const adds = ask.choices.flatMap((c) => c.actions as unknown as TodoAction[]).filter((a): a is Open['adds'][number] => a.do === 't.add' && a.known !== undefined);
  return adds.length === ask.choices.length && adds.length ? { id: ask.id, adds } : null;
}

/** 他只回了一个时间。没说到的照原来那句 */
function answerAsk(ctx: Ctx, { id, adds }: Open, said: Said, now: number): Plan | null {
  const zone = ctx.person.timezone;
  const { text, known = { dates: [], times: [] } } = adds[0];
  if (said.relative && said.timed) return make(ctx, text, said, now, id);
  if (said.part && !said.timed && !said.dated && known.times.length) {
    // 问“上午还是下午”，他说“下午”
    const [from, to] = { am: [5, 11], noon: [11, 13], pm: [12, 18], night: [18, 25] }[said.part];
    const fits = adds.filter((a) => {
      const hour = Number(localOf(a.remindAt!, zone).time.slice(0, 2));
      return [hour, hour + 24].some((h) => h >= from && h <= to);
    });
    if (fits.length === 1) return plan({ ...fits[0], ask: id });
    return plan({ do: 't.ask', say: ctx.zh ? '还差一点，是哪个时间？' : 'Which one exactly?', choices: adds.map((a) => ({ text: sayWhenShort(a.remindAt!, adds.map((x) => x.remindAt!), zone, now, ctx.zh), actions: [a] as unknown as Action[] })) });
  }
  const repeat = said.options[0].repeat ?? (said.dated ? undefined : known.repeat);
  const v = said.vague;
  const pad = (h: number) => `${String(h % 24).padStart(2, '0')}:${String(v?.minute ?? 0).padStart(2, '0')}`;
  // 知道是哪天了，只差几点
  const fixed = !said.dated && (known.dates.length > 0 || known.repeat);
  const times = said.timed || said.part ? (fixed && v ? (v.hour >= 8 ? [pad(v.hour)] : [pad(v.hour), pad(v.hour + 12)]) : null) : known.times;
  const options: When[] = said.dated
    ? said.options.flatMap((o) => (times?.length ? times.map((time) => ({ ...o, time })) : [o]))
    : (known.dates.length ? known.dates : [undefined]).flatMap((date) => (times ?? said.options.map((o) => o.time)).map((time) => ({ ...(date ? { date } : said.options[0].date ? { date: said.options[0].date } : {}), ...(time ? { time } : {}), ...(repeat ? { repeat } : {}) })));
  return make(ctx, text, { options, timed: said.timed || known.times.length > 0 }, now, id);
}

/** “改成六点”“改到后天” */
function changeTime(ctx: Ctx, item: Item, said: Said, now: number): Plan | null {
  const zone = ctx.person.timezone;
  const set = (x: Scheduled) => setOf(item, 'time', { ...x.timing }, x.guessed);
  const r = repeatOf(item);
  const [only] = said.options;
  // 叫过的看原定的时间，不看过一会儿还要再催的那次
  const old = isPending(item, now) ? item.occurrenceAt : (item.remindAt ?? item.occurrenceAt);
  const before = localOf(old ?? now, zone);
  const like = likeBefore(said, before.time);
  if (only.repeat) {
    // 改成重复的：没说几点照原来的，从原来那天开始
    const times = said.timed ? (like ?? said.options.map((o) => o.time)) : [said.part ? only.time : before.time];
    const from = !r && old !== null && old > now && !only.date ? { date: before.date } : {};
    return settle(ctx, distinct(times).map((time) => ({ ...only, ...from, time })), now, set);
  }
  if (r) {
    // 重复的只说了哪天，说不准是改一次还是以后都改
    if (said.dated || !said.timed) return null;
    return settle(ctx, distinct(like ?? [only.time]).map((time) => ({ date: r.repeat.from, time, repeat: { ...r.repeat, monthDay: r.anchorDay ?? undefined } })), now, set);
  }
  if (old === null || only.inMinutes) return settle(ctx, said.options, now, set);
  if (!said.timed && !said.part) return settle(ctx, said.options.map((o) => ({ ...o, time: before.time })), now, set);
  const dates = said.dated ? distinct(said.options.map((o) => o.date)) : old > now ? [!said.vague && only.date && only.time === '00:00' ? addDays(before.date, 1) : before.date] : [];
  if (!dates.length) return settle(ctx, said.options, now, set);
  return settle(ctx, dates.flatMap((date) => distinct(like ?? [only.time]).map((time) => ({ date, time }))), now, set);
}

/** 没说上午下午时看原来的。“下午三点”改成“六点”是下午六点，改成“十点”就两种都像 */
function likeBefore({ vague }: Said, before: string): string[] | null {
  if (!vague) return null;
  const { hour, minute } = vague;
  const at = (h: number) => `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  if (hour === 12) return [at(12)];
  if (before < '12:00') return [at(hour < 6 ? hour + 12 : hour)];
  return hour >= 8 && before < '18:00' ? [at(hour), at(hour + 12)] : [at(hour + 12)];
}

export const asksEn = (text: string) => /^(?:see you|talk to you|tell me|show me|give me|is|are|do|does|did|can|could|will|what|when|where|who|how|why|i|we|he|she|they|it|my)\b/i.test(text);

export const DOES = /^(?:pay|take|call|phone|buy|water|feed|do|go|run|clean|check|send|submit|study|read|walk|drink|eat|exercise|practi[cs]e|write|wash|charge|back up|stretch|meditate|review|email|text|pick|drop|get|make|cook|visit|order|renew|tidy|log|update|change|put|bring|return|empty)\b/i;
export const LEAD_EN = /^(?:(?:please|hey|hi|ok|okay|can you|could you|would you|i need you to|i want you to),? )*/i;
export const CALL_EN = /^(?:(?:remind|ping|notify) me|tell me(?= (?:to|at|in) )|set (?:a |an |up an? )?(?:reminder|alarm)|wake me(?: up)?)(?: (?=.)|$)/i;
export const tidyEn = (what: string) => what.trim().replace(/^(?:(?:to|that|about|of) )+/i, '').replace(/^i (?:need|have) to /i, '').replace(/^for (?:the|my|our) /i, '').replace(/[\s,]+$/, '');

async function addEn(ctx: Ctx, text: string, now: number, items: Todo[], open: Open | null): Promise<Plan | null> {
  const zone = ctx.person.timezone;
  const said = text.slice(LEAD_EN.exec(text)![0].length);
  if (isSpoken(said)) return null;
  const alone = readWhenEn(said, zone, now);
  if (alone) return open ? answerAsk(ctx, open, alone, now) : alone.relative ? settleLater(ctx, freshCalled(items, now), alone, now) : null;
  // “tomorrow at 3pm remind me to …”：挪到后面，和平常的说法一样
  const turned = /^(.+?),? (?:please )?(remind me|wake me(?: up)?) ?(.*)$/i.exec(said);
  const front = turned && !CALL_EN.test(said) && readWhenEn(turned[1], zone, now) ? `${turned[2]} ${turned[3]} ${turned[1]}`.replace(/\s+/g, ' ') : said;
  const call = CALL_EN.exec(front);
  const wake = /^wake/i.test(call?.[0] ?? '');
  const alarm = wake || /^set/i.test(call?.[0] ?? '');
  const rest = plainTimes(front.slice(call?.[0].length ?? 0).replace(/^for /i, ''), alarm);
  const body = wake ? plainTimes(`wake ${rest}`).slice(5) : rest;
  const found = splitEn(body, zone, now);
  // 没说 remind me 的，只认“pay rent every month”这样一上来就说做什么的。“Traffic is bad every morning”是在聊天
  if (!call && (!found?.said.options[0].repeat || !DOES.test(found.text) || !(found.said.timed || ['month', 'year'].includes(found.said.options[0].repeat.unit)) || /\b(?:is|are|was|am)\b/i.test(found.text))) return null;
  const what = tidyEn(found?.text ?? body);
  if (call && /^remind/i.test(call[0]) && found?.said.timed && !found.said.options[0].repeat && (!what || /^again$/i.test(what))) {
    const mine = freshCalled(items, now);
    if (mine.length) return settleLater(ctx, mine, found.said, now);
  }
  if (!what) return found && call ? make(ctx, wake ? 'Wake up' : 'Time is up', found.said, now) : null;
  if (!clearEn(what)) return null;
  return found ? make(ctx, what, found.said, now) : /^remind/i.test(call![0]) ? askTime(ctx, what, now) : null;
}
