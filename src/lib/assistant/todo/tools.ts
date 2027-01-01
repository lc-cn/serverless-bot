import type { Change, Item } from '../items';
import { isTimeZone } from '../people';
import type { Ctx, Tool, ToolResult } from '../registry';
import { eventKey, type Action } from '../turns';
import { clip, setOf, type TodoAction } from './actions';
import { calledOf, justSetOf, lastOf, openTodos, quotedIn, searchItems, withCalled, type Todo } from './find';
import { listItems } from '../items';
import { repeatOf } from './repeat';
import { addOf, askDrop, dropOf, pick } from './rules';
import { doneChange, isPending, laterChange, nagChange, onceChange, putOff, reopenChange, schedule, type Problem, type Scheduled, type When } from './timing';
import { HOUR, isDate, localOf, MINUTE } from './time';

/** 给 AI 用的。它只填他当地的日期和时间，换算、核对、找是哪一条都由程序做；提醒的内容不交给它 */

const WHEN = {
  date: { type: 'string', description: '哪天叫，YYYY-MM-DD。重复的填从哪天开始，没说就不填' },
  time: { type: 'string', description: '几点叫，24 小时制 HH:MM。没说就不填' },
  deadline: { type: 'string', description: '只说了哪天截止、没说哪天叫时填，YYYY-MM-DD' },
  in_minutes: { type: 'integer', description: '过多少分钟叫' },
  repeat: {
    type: 'object',
    description: '重复的才填',
    properties: {
      unit: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
      every: { type: 'integer', description: '每几天、几周、几个月，默认 1' },
      weekdays: { type: 'array', items: { type: 'integer' }, description: '每周的哪几天，0 是周日' },
      month_day: { type: 'integer', description: '每月几号，最后一天填 31' },
      until: { type: 'string', description: '最后一天，YYYY-MM-DD' },
    },
    required: ['unit'],
  },
} as const;

const NAG = { type: 'string', enum: ['once', 'off', 'on'], description: '没理会时：once 再叫一次（默认），off 不再催，on 一直催到做完' } as const;
const WHY: Record<Problem, string> = {
  none: '没有写什么时候叫。先问他。',
  bad: '日期或时间写得不对，照格式重新填。',
  past: '这个时间已经过了。问他要改到什么时候，不要自己挑。',
  ended: '照这样重复，一次都不会叫。问他从哪天到哪天。',
};

const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
/** 有的模型会把数字写成字符串 */
const number = (x: unknown) => (x === undefined || x === null || x === '' ? undefined : Number(x));
const isNag = (x: unknown): x is Item['nag'] => x === 'once' || x === 'off' || x === 'on';

/** 一样都没写返回 null */
export function whenOf(args: Record<string, unknown>): When | null {
  const raw = args.repeat && typeof args.repeat === 'object' ? (args.repeat as Record<string, unknown>) : null;
  const time = text(args.time)?.replace(/^(\d):/, '0$1:').slice(0, 5);
  const when: When = {
    date: text(args.date),
    time,
    deadline: text(args.deadline),
    inMinutes: number(args.in_minutes) || undefined,
    ...(raw?.unit
      ? { repeat: { unit: raw.unit as 'day', every: number(raw.every), weekdays: Array.isArray(raw.weekdays) && raw.weekdays.length ? raw.weekdays.map(Number).map((d) => (d === 7 ? 0 : d)) : undefined, monthDay: number(raw.month_day) || undefined, until: text(raw.until) } }
      : {}),
  };
  return Object.values(when).some((x) => x !== undefined) ? when : null;
}

const acts = (...actions: TodoAction[]): ToolResult => ({ actions: actions as unknown as Action[] });

/** 改时间：没说的照原来的 */
function retime(item: Item, when: When, onlyThis: boolean, zone: string, now: number): { change: Change; guessed: boolean } | Problem {
  const r = repeatOf(item);
  // 叫过的看原定的时间，不看过一会儿还要再催的那次
  const old = localOf((isPending(item, now) ? item.occurrenceAt : (item.remindAt ?? item.occurrenceAt)) ?? now, zone);
  if (when.repeat) {
    // 规律没变、只改了一部分时，起点照旧，“每两周”才不会错开
    const same = r && r.repeat.unit === when.repeat.unit && r.repeat.every === (when.repeat.every ?? 1);
    const made = schedule({ ...when, date: when.date ?? (same ? r.repeat.from : !r && item.remindAt !== null && item.remindAt > now ? old.date : undefined), time: when.time ?? (r?.repeat.time ?? (item.occurrenceAt === null ? undefined : old.time)) }, zone, now);
    return typeof made === 'string' ? made : { change: made.timing, guessed: made.guessed };
  }
  const moving = when.date === undefined && when.deadline === undefined && when.inMinutes === undefined;
  if (r && moving && !onlyThis) {
    const made = schedule({ date: r.repeat.from, time: when.time, repeat: { ...r.repeat, monthDay: r.anchorDay ?? undefined } }, zone, now);
    return typeof made === 'string' ? made : { change: made.timing, guessed: false };
  }
  const known = item.remindAt !== null || item.occurrenceAt !== null;
  const wanted: When = known && when.inMinutes === undefined && when.deadline === undefined ? { date: when.date ?? (old.date >= localOf(now, zone).date ? old.date : undefined), time: when.time ?? old.time } : when;
  const made = schedule(wanted, zone, now);
  if (typeof made === 'string') return made;
  return { change: r ? onceChange(item, made.timing.remindAt, zone) : made.timing, guessed: made.guessed };
}

export const todoPrompt = (ctx: Ctx): string =>
  [
    '提醒：说清了事情和时间就直接设。一句里有几件就调用几次，一天几个时间也分几次设。截止的日子写进 text。“三点”说不清是上午还是下午时先问。',
    '他要你盯着哪个网页、有新通知就告诉他：你在这里做不到，请他到网页上这个机器人的“自动消息”里设。',
    '只能提醒他自己，不能替他提醒别人。按小时重复的做不到，可以改成一天几个固定的时间。',
    ...(localOf(Date.now(), ctx.person.timezone).time < '05:00' ? ['现在是半夜，他说的“明天”可能是睡醒以后的今天，先问清是几号。'] : []),
  ].join('\n');

export function todoTools(ctx: Ctx): Tool[] {
  const { person, zh, event } = ctx;
  let zone = person.timezone;
  let acted = false;
  /** 一句话里要删好几件，合成一问：没有编号的平台只认得最近的一组按钮 */
  let asking: { items: Item[]; ask: Extract<TodoAction, { do: 't.ask' }> } | null = null;
  return [
    {
      name: 'add_reminder',
      description: '设一个提醒，到点在聊天里叫他',
      kind: 'write',
      parameters: { type: 'object', properties: { text: { type: 'string', description: '要做什么，用他的话，不含叫他的时间' }, ...WHEN, nag: NAG }, required: ['text'] },
      async run(_ctx, args) {
        const what = text(args.text);
        const when = whenOf(args);
        if (!what) return { say: '没有写要做什么。' };
        const made: Scheduled | Problem = when ? schedule(when, zone, Date.now()) : 'none';
        if (typeof made === 'string') return { say: WHY[made] };
        acted = true;
        return acts({ ...addOf(what, made), ...(isNag(args.nag) ? { nag: args.nag } : {}) } as TodoAction);
      },
    },
    {
      name: 'change_reminder',
      description: '改、完成、推迟或删掉一个已有的提醒。是哪一条由程序来找',
      kind: 'write',
      parameters: {
        type: 'object',
        properties: {
          which: { type: 'string', description: '是哪一条：他话里说到的事，如“开会”；说的是刚才那条时填 last' },
          do: { type: 'string', enum: ['change', 'done', 'later', 'undone', 'delete'], description: 'change 改时间、内容或催不催；done 做完了；later 这次晚点再叫；undone 其实还没做完；delete 不要了' },
          new_text: { type: 'string', description: '改内容时填' },
          ...WHEN,
          no_repeat: { type: 'boolean', description: '以后不重复了' },
          only_this: { type: 'boolean', description: '重复的只改这一次' },
          nag: NAG,
        },
        required: ['which', 'do'],
      },
      async run(_ctx, args) {
        const now = Date.now();
        const which = text(args.which) ?? 'last';
        const what = String(args.do);
        const open = await openTodos(person.id);
        // 做完的也可能是点错了
        const items = what === 'undone' ? [...(await withCalled(person.id, (await listItems(person.id, 'todo', { done: true })).filter((x) => now - (x.doneAt ?? 0) < 48 * HOUR))), ...open] : open;
        acted = true;
        const ours = ctx.quoted?.ours ?? false;
        const quoted = ours ? quotedIn(items, ctx.quoted!.text) : [];
        const last = /^(?:last|最后|最近|刚才|刚刚|这条|这个|那条|那个)/i.test(which);
        const just = last && !ours && what === 'later' ? await justSetOf(person.id, items, eventKey(event.id), now) : [];
        const found = !last ? searchItems(items, which) : ours ? quoted : what === 'later' && just.length ? just : what === 'done' || what === 'later' ? orElse(calledOf(items, now), await lastOf(person.id, items, eventKey(event.id), now)) : await lastOf(person.id, items, eventKey(event.id), now);
        if (!found.length) return { say: last ? '没有找到他说的是哪一条，问他是哪件事。' : '没有找到这件事。告诉他没有这个提醒，不要新设。' };
        const when = whenOf(args);
        const problems: string[] = [];
        const make = (item: Item): TodoAction | null => {
          const made = when && (when.repeat || what !== 'done') ? retime(item, when, args.only_this === true, zone, now) : null;
          if (typeof made === 'string') return problems.push(WHY[made]), null;
          switch (what) {
            case 'done':
              return setOf(item, 'done', doneChange(item, zone, now));
            case 'later':
{
              const at = when && laterAt(when, zone, now);
              if (when && !at) return problems.push(WHY.past), null;
              const put = !at || (when.inMinutes && !isPending(item, now)) ? putOff(item, zone, now, (when?.inMinutes ?? 60) * MINUTE) : isPending(item, now) ? laterChange(item, at, zone, now) : retime(item, when!, true, zone, now);
              return typeof put === 'string' ? (problems.push(WHY[put]), null) : setOf(item, 'later', 'guessed' in put ? put.change : put);
            }
            case 'undone':
              return setOf(item, 'open', reopenChange(item, zone, now, made?.change.remindAt ?? undefined));
            case 'change': {
              const renamed = text(args.new_text);
              const at = item.remindAt ?? item.occurrenceAt;
              const change: Change = {
                ...(isNag(args.nag) ? nagChange(item, args.nag, zone, now) : {}),
                // 时间也改了，已经排上的那次就不发了
                ...(made ? { keep: undefined } : {}),
                ...(made?.change ?? (args.no_repeat === true ? { repeat: null, anchorDay: null, nextAt: null, ...(item.remindAt === item.nextAt && item.occurrenceAt !== item.remindAt ? { remindAt: null } : {}) } : {})),
                ...(renamed ? { text: clip(renamed) } : {}),
              };
              if (!Object.keys(change).length) return problems.push('没有写要改什么。先问他。'), null;
              return setOf(item, made || renamed || args.no_repeat === true || at === null ? 'time' : 'nag', change, made?.guessed);
            }
            default:
              return problems.push('do 写得不对。'), null;
          }
        };
        if (what === 'delete') {
          if (found.length > 1) return pick(zh ? '删掉哪一件？' : 'Which one should I delete?', found, zh, zone, (x) => dropOf(x, zh));
          const [item] = found;
          if (asking) {
            if (asking.items.some((x) => x.id === item.id)) return { say: '已经在问他了。' };
            asking.items.push(item);
            const names = asking.items.map((x) => x.text ?? (zh ? '这条提醒' : 'this reminder'));
            asking.ask.say = zh ? `要删掉这 ${names.length} 件吗？\n${names.map((x) => `· ${x}`).join('\n')}` : `Delete these ${names.length}?\n${names.map((x) => `· ${x}`).join('\n')}`;
            asking.ask.choices[0].actions.push(dropOf(item, zh) as unknown as Action);
            return { say: '收到，和上一件一起问他。' };
          }
          const plan = askDrop(found, zh, zone, false);
          asking = { items: [item], ask: plan.actions[0] as unknown as Extract<TodoAction, { do: 't.ask' }> };
          return plan;
        }
        // 对得上的字不多，不敢直接改
        const sure = last || searchItems(items, which, true).length > 0;
        const made = found.map(make);
        if (made.some((x) => !x)) return { say: problems[0] };
        return found.length === 1 && sure ? acts(made[0]!) : pick(zh ? '是哪一件？' : 'Which one?', found, zh, zone, (x) => made[found.findIndex((y) => y.id === x.id)]!);
      },
    },
    {
      name: 'list_reminders',
      description: '把要做的列给他看，由程序列出来。你看不到内容',
      kind: 'look',
      parameters: { type: 'object', properties: { from: { type: 'string', description: '从哪天，YYYY-MM-DD。看全部就不填' }, to: { type: 'string', description: '到哪天，YYYY-MM-DD' } } },
      async run(_ctx, args) {
        const [from, to] = [text(args.from), text(args.to)];
        return [from, to].some((d) => d && !isDate(d)) ? { say: WHY.bad } : acts({ do: 't.list', ...(from ? { from } : {}), ...(to ? { to } : {}) });
      },
    },
    {
      name: 'set_timezone',
      description: '他说人在别的地方、要换时区时用。同时还要设提醒的，先换时区',
      kind: 'write',
      parameters: { type: 'object', properties: { timezone: { type: 'string', description: 'IANA 时区，如 Asia/Tokyo' } }, required: ['timezone'] },
      async run(_ctx, args) {
        const wanted = String(args.timezone ?? '');
        if (!isTimeZone(wanted)) return { say: '没有这个时区，写 IANA 的名字。' };
        if (acted) return acts({ do: 't.say', text: zh ? '时区没有换，上面的时间还是按原来的时区。要换的话单独说一句，比如“时区改成东京”，再改时间。' : 'I did not change your time zone, so the times above use the old one. Ask for the time zone change on its own, then adjust the times.' });
        const from = zone;
        // 这句话里后面设的都按新时区
        zone = wanted;
        return acts({ do: 't.zone', zone: wanted, from });
      },
    },
  ];
}

const orElse = (a: Todo[], b: Todo[]) => (a.length ? a : b);
/** 晚点叫的时间。不重复，也不靠原来的时间 */
function laterAt(when: When, zone: string, now: number): number | null {
  const made = schedule({ ...when, repeat: undefined }, zone, now);
  return typeof made === 'string' ? null : made.timing.remindAt;
}
