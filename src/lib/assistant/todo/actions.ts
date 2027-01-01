import type { ReplyButton } from '@/lib/bots/reply-extras';
import { closeAsk, createAsk } from '../asks';
import { addItem, changeItem, deleteItem, getItem, itemIdOf, type Change, type Item, type Timing } from '../items';
import { getPerson, updatePerson, type Person } from '../people';
import type { Doing, Said } from '../registry';
import type { Action } from '../turns';
import { openTodos } from './find';
import { deadlineIn } from './deadline';
import { repeatOf, sayRepeat, type Repeat } from './repeat';
import { isPending, nagChange, putOffTo, rezoneChange, type When } from './timing';
import { localOf, MINUTE, sayClock, sayDate, sayTime } from './time';

/** 真正去做，并照着存好的写回执 */

export type What = 'done' | 'later' | 'time' | 'text' | 'nag' | 'open';
type Choice = { text: string; actions: Action[] };
/** 问时间时已经知道的：答的时候没说的照这个 */
export type Known = { dates: string[]; times: string[]; repeat?: When['repeat'] };
export type TodoAction =
  | ({ do: 't.add'; text: string; /** 时间是我们替他定的 */ guessed?: boolean; /** 回答的是哪一问，设好以后那些按钮就不能再点 */ ask?: string; known?: Known } & Timing)
  | { do: 't.set'; id: string; seq: number; /** 定下来时是哪一次的，中间换了就不改 */ occ: number | null; what: What; change: Change; guessed?: boolean }
  | { do: 't.drop'; id: string; text: string }
  | { do: 't.clear'; ids: string[] }
  | { do: 't.keep'; ask?: string }
  | { do: 't.say'; text: string }
  | { do: 't.list'; /** YYYY-MM-DD */ from?: string; to?: string }
  | { do: 't.zone'; zone: string; /** 原来的时区 */ from: string }
  | { do: 't.ask'; say: string; choices: Choice[] };

const MAX_TEXT = 200;
const MAX_SHOWN = 10;

export const clip = (text: string) => text.trim().slice(0, MAX_TEXT);
const named = (item: Pick<Item, 'text'>, zh: boolean) => item.text ?? (zh ? '这条提醒' : 'this reminder');

/** 还没叫过的，推迟就是改时间，不说“再叫你” */
export const setOf = (item: Item, what: What, change: Change, guessed = false): TodoAction => ({ do: 't.set', id: item.id, seq: item.seq, occ: item.occurrenceAt, what: what === 'later' && change.occurrenceAt !== undefined && change.occurrenceAt === change.remindAt ? 'time' : what, change, ...(guessed ? { guessed } : {}) });

/** 这一条现在是什么时候叫。重复的说规律和下一次 */
export function sayWhen(item: Item, zone: string, now: number, zh: boolean): string {
  const r = repeatOf(item);
  const today = localOf(now, zone).date;
  const rule = r ? sayRepeat(r, today, zh) : '';
  /** 和规律里的时间一样就只说哪天 */
  const nextTime = (at: number) => {
    const { date, time } = localOf(at, zone);
    const when = time === r?.repeat.time ? sayDate(date, today, zh) : sayTime(at, zone, now, zh);
    return zh ? `下次 ${when}` : `next: ${when}`;
  };
  if (isPending(item, now)) {
    // 叫过了还没做：说原定的时间，不说过一会儿还要再催的那次
    const was = `${zh ? '原定' : 'was due '}${sayTime(item.occurrenceAt!, zone, now, zh)}`;
    const again = putOffTo(item, now);
    const put = again === null ? '' : zh ? `，${sayTime(again, zone, now, zh)} 再叫` : `, again ${sayTime(again, zone, now, zh)}`;
    if (!r) return `${was}${put}`;
    const more = item.nextAt === null ? rule : `${rule}${zh ? '，' : ', '}${nextTime(item.nextAt)}`;
    return `${was}${put}${zh ? `（${more}）` : ` (${more})`}`;
  }
  const next = item.remindAt ?? item.nextAt;
  if (!r) return next === null ? (zh ? '没定时间' : 'no time set') : sayTime(next, zone, now, zh);
  if (next === null) return rule;
  return zh ? `${rule}（${nextTime(next)}）` : `${rule} (${nextTime(next)})`;
}

const guessedNote = (item: Item, zone: string, zh: boolean) => {
  const clock = sayClock(localOf(item.remindAt ?? 0, zone).time, zh);
  return zh ? `\n没说几点，先按${clock}，要改就说“改成几点”。` : `\nYou gave no time, so I used ${clock}. Say “change it to …” if you want another.`;
};

export async function execute(doing: Doing, action: Action): Promise<Said> {
  const { person, op, zh } = doing;
  const zone = person.timezone;
  const now = Date.now();
  const a = action as unknown as TodoAction;
  switch (a.do) {
    case 't.add': {
      const { do: _do, text, guessed, ask, known: _known, ...timing } = a;
      if (isOver(timing.remindAt, now)) return { text: zh ? `这个时间已经过了，没有设：${text}。请再说一次什么时候叫你。` : `That time has passed, so nothing was set: ${text}. Please tell me a new time.` };
      // 同一件事、同一个时间说了两遍：不多设一条。平台重发的那次照常
      const same = (await openTodos(person.id)).find((x) => x.text === clip(text) && sameTimes(x, timing));
      if (same && same.id !== itemIdOf(person.id, op)) {
        if (timing.nag && timing.nag !== same.nag) {
          if (ask) await closeAsk(person.id, ask, op);
          return change(doing, setOf(same, 'nag', nagChange(same, timing.nag, zone, now)) as Extract<TodoAction, { do: 't.set' }>, now);
        }
        if (ask) await closeAsk(person.id, ask, op);
        const when = sayWhen(same, zone, now, zh);
        return { text: zh ? `这条已经设过了，没有再设一遍。${when} 叫你：${named(same, zh)}` : `This is already set, so I did not add it again. ${when[0].toUpperCase()}${when.slice(1)}: ${named(same, zh)}` };
      }
      const item = await addItem(person.id, op, { ...timing, kind: 'todo', text: clip(text) });
      if (!item) return { text: zh ? '要做的太多了，存不下了。先做完或删掉几件吧。' : 'You have too many reminders. Finish or delete some first.' };
      if (ask) await closeAsk(person.id, ask, op);
      const when = sayWhen(item, zone, now, zh);
      return { text: (zh ? `设好了，${when} 叫你：${named(item, zh)}` : `Done. ${when[0].toUpperCase()}${when.slice(1)}: ${named(item, zh)}`) + (guessed ? guessedNote(item, zone, zh) : '') };
    }
    case 't.set':
      return change(doing, a, now);
    case 't.drop':
      await deleteItem(person.id, a.id);
      return { text: zh ? `删掉了：${a.text}` : `Deleted: ${a.text}` };
    case 't.clear':
      for (const id of a.ids) await deleteItem(person.id, id);
      return { text: zh ? `${a.ids.length} 件提醒都删掉了。` : `Deleted ${a.ids.length} reminders.` };
    case 't.keep':
      if (a.ask) {
        await closeAsk(person.id, a.ask, op);
        return { text: zh ? '好，不设了。' : 'OK, I won’t set it.' };
      }
      return { text: zh ? '好，没有动。' : 'OK, nothing changed.' };
    case 't.say':
      return { text: a.text };
    case 't.list':
      return { text: await list(person, a, now, zh) };
    case 't.zone': {
      await moveZone(person, a.zone, op, a.from);
      // 同一句话里后面设的，回执按新时区说
      person.timezone = a.zone;
      const clock = sayClock(localOf(now, a.zone).time, zh);
      return { text: zh ? `时区改成 ${a.zone} 了，那里现在是${clock}。重复的提醒以后按新时区叫，只叫一次的还是原来那个时刻。` : `Your time zone is now ${a.zone}, where it is ${clock}. Repeating reminders follow it. One-time reminders keep their original moment.` };
    }
    case 't.ask':
      return { text: a.say, buttons: await createAsk(person.id, op, a.choices) };
  }
}

/** 每天、每周这样的，从哪天开始说的不影响以后哪天叫；原来那条已经在叫、或更早开始叫，就是同一条 */
function sameTimes(x: Item, timing: Timing): boolean {
  const [old, wanted] = [x.repeat ?? null, timing.repeat ?? null] as (Repeat | null)[];
  if ((x.anchorDay ?? null) !== (timing.anchorDay ?? null)) return false;
  if (!old || !wanted || old.every !== 1) return x.remindAt === timing.remindAt && JSON.stringify(old) === JSON.stringify(wanted);
  // 每年的那天只写在 from 里
  const rule = (r: Repeat) => JSON.stringify({ ...r, from: r.unit === 'year' ? r.from.slice(5) : undefined });
  return rule(old) === rule(wanted) && Math.min(x.remindAt ?? Infinity, x.nextAt ?? Infinity) <= (timing.remindAt ?? 0);
}

/** 推迟到截止那天或更晚：设还是照设，但要说一声 */
function lateNote(item: Item, zone: string, zh: boolean): string {
  const last = item.text && item.repeat === null ? deadlineIn(item.text, localOf(item.createdAt, zone).date) : null;
  if (!last || item.remindAt === null) return '';
  const { date } = localOf(item.remindAt, zone);
  // 当天截止又写了几点的，可能还来得及
  if (date < last || (date === last && /[\d一二两三四五六七八九十][点:：]/.test(item.text!))) return '';
  const day = sayDate(last, date, zh);
  return zh ? `\n⚠️ 这件事${day}截止，${date === last ? '那时可能来不及了' : '那时已经过了'}。想早点叫，就直接说几点，比如“晚上九点再叫我”。` : `\n⚠️ This is due ${day}, so that ${date === last ? 'may be too late' : 'is after the deadline'}. To be reminded sooner, tell me a time, such as “remind me at 9pm”.`;
}

/** 按钮放了很久才点，上面的时间早过了 */
const isOver = (at: number | null | undefined, now: number) => typeof at === 'number' && at < now - 5 * MINUTE;

async function change({ person, op, zh }: Doing, a: Extract<TodoAction, { do: 't.set' }>, now: number): Promise<Said> {
  const zone = person.timezone;
  if (isOver(a.change.remindAt, now)) return { text: zh ? '这个时间已经过了，没有改。请再说一次改到什么时候。' : 'That time has passed, so nothing changed. Please tell me a new time.' };
  let done = await changeItem(person.id, a.id, { seq: a.seq, op }, a.change);
  // 正好又叫了一次、改了文字：还是同一次的，照样改
  for (let n = 0; n < 3 && done.result === 'changed' && done.item!.state !== 'done' && done.item!.occurrenceAt === a.occ; n++) {
    // 正在排的那一下很快就好
    if (done.item!.state === 'queued') await new Promise((resolve) => setTimeout(resolve, 200));
    done = await changeItem(person.id, a.id, { seq: done.item!.seq, op }, a.change);
  }
  const { item, result } = done;
  if (!item) return { text: zh ? '这条已经删掉了。' : 'This one was already deleted.' };
  const name = named(item, zh);
  const when = sayWhen(item, zone, now, zh);
  if (result !== 'ok') return { text: staleText(item, zone, now, zh) };
  const repeats = item.state !== 'done' && repeatOf(item) !== null;
  const note = a.guessed ? guessedNote(item, zone, zh) : '';
  switch (a.what) {
    case 'done':
      return { text: repeats ? (zh ? `好，这次做完了：${name}\n${when}` : `Nice, done for this time: ${name}\n${when}`) : zh ? `好，做完了：${name}` : `Nice, done: ${name}` };
    case 'later': {
      const next = sayTime(item.remindAt ?? now, zone, now, zh);
      return { text: (zh ? `好，${next} 再叫你：${name}` : `OK, I will remind you ${next}: ${name}`) + lateNote(item, zone, zh) };
    }
    case 'open': {
      const next = sayTime(item.remindAt ?? now, zone, now, zh);
      return { text: zh ? `好，还没做完。${next} 再叫你：${name}` : `OK, still open. I will remind you ${next}: ${name}` };
    }
    case 'nag':
      return {
        text: {
          off: isPending(item, now) ? (zh ? `好，不再催了：${name}` : `OK, no more nudging: ${name}`) : zh ? `好，到点只叫一次，不再催：${name}` : `OK, I will only call once, no nudging: ${name}`,
          once: zh ? `好，没理会的话再叫一次：${name}` : `OK, I will nudge you once more if you miss it: ${name}`,
          on: zh ? `好，会一直催到你做完，每小时一次，一天最多 5 次，夜里不响：${name}` : `OK, I will nudge you hourly until it is done, up to 5 times a day and not at night: ${name}`,
        }[item.nag],
      };
    default:
      if (isPending(item, now)) return { text: zh ? `改好了：${name}` : `Changed: ${name}` };
      return { text: (zh ? `改好了，${when} 叫你：${name}` : `Changed. ${when[0].toUpperCase()}${when.slice(1)}: ${name}`) + note };
  }
}

/** 按钮是以前那次的，或者中间被改过 */
export function staleText(item: Item, zone: string, now: number, zh: boolean): string {
  const name = named(item, zh);
  if (item.state === 'done') return zh ? `这条已经做完了：${name}` : `This one is already done: ${name}`;
  const when = sayWhen(item, zone, now, zh);
  return zh ? `这条后来变过，没有动它。现在是${when}：${name}` : `This one has changed since, so I left it alone. It is now ${when}: ${name}`;
}

async function list(person: Person, { from, to }: { from?: string; to?: string }, now: number, zh: boolean): Promise<string> {
  const zone = person.timezone;
  const all = await openTodos(person.id);
  const some = Boolean(from || to);
  const dayOf = (x: Item) => {
    const at = x.remindAt ?? x.occurrenceAt;
    return at === null ? null : localOf(at, zone).date;
  };
  const items = all.filter((x) => {
    const day = dayOf(x);
    return !some || (day !== null && (!from || day >= from) && (!to || day <= to));
  });
  const today = localOf(now, zone).date;
  const range = some ? (from === to ? sayDate(from!, today, zh) : [from, to].map((d) => (d ? sayDate(d, today, zh) : '')).join(zh ? ' 到 ' : ' to ')) : '';
  if (!items.length) return zh ? (some ? `${range}没有要做的。` : '现在没有要做的。') : some ? `Nothing to do for ${range}.` : 'You have nothing to do right now.';
  const late = items.filter((x) => isPending(x, now));
  const coming = items.filter((x) => !late.includes(x));
  const line = (x: Item) => `· ${named(x, zh)}${zh ? '：' : ': '}${sayWhen(x, zone, now, zh)}`;
  // 积了很多没做的，也要看得到接下来的。没做的先说最近的
  const shownLate = late.sort((a, b) => b.occurrenceAt! - a.occurrenceAt!).slice(0, Math.max(MAX_SHOWN / 2, MAX_SHOWN - coming.length));
  const shown = coming.slice(0, MAX_SHOWN - shownLate.length);
  const left = { late: late.length - shownLate.length, coming: coming.length - shown.length };
  return [
    ...(some ? [`${range}${zh ? '：' : ':'}`] : []),
    ...(late.length ? [zh ? '到了时间、还没做完的：' : 'Due but not done:', ...shownLate.map(line), ...(left.late ? [zh ? `· 还有 ${left.late} 件更早的` : `· ${left.late} older ones`] : [])] : []),
    ...(shown.length ? [...(late.length ? [zh ? '接下来：' : 'Coming up:'] : []), ...shown.map(line)] : []),
    ...(left.coming ? [zh ? `后面还有 ${left.coming} 件。` : `${left.coming} more after that.`] : []),
    ...(left.late || left.coming ? [zh ? '网页上都看得到。' : 'The website shows them all.'] : []),
  ].join('\n');
}

/** 换时区。重来时照着新时区再算一遍，结果一样 */
export async function moveZone(person: Person, zone: string, op: string, before = person.timezone): Promise<void> {
  // 先改人：改到一半断了，没重算的那几条叫完一次以后也会按新时区走
  await updatePerson((await getPerson(person.id)) ?? person, { timezone: zone });
  for (const old of await openTodos(person.id)) {
    for (let item: Item | null = old, n = 0; item && n < 3; n++) {
      const wanted = rezoneChange(item, zone, Date.now(), before);
      if (!wanted || (await changeItem(person.id, item.id, { seq: item.seq, op }, wanted)).result === 'ok') break;
      item = await getItem(person.id, item.id);
    }
  }
}

const MAX_NAME = { zh: 7, en: 18 };
const short = (text: string, zh: boolean) => {
  const max = zh ? MAX_NAME.zh : MAX_NAME.en;
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
/** 一件在按钮上的几种写法：名字；名字和几点；名字、哪天和几点 */
export function namesOf(item: Item, zh: boolean, zone: string): string[] {
  const name = short(named(item, zh), zh);
  const at = item.occurrenceAt ?? item.remindAt;
  if (at === null) return [name];
  const { date, time } = localOf(at, zone);
  return [name, `${name} ${sayClock(time, zh)}`, `${name} ${sayDate(date, date, zh)}${zh ? '' : ','} ${sayClock(time, zh)}`];
}

/** 几件里挑一件的按钮。名字一样的写上时间，还一样就加上序号 */
export function nameButtons(items: Item[], zh: boolean, zone: string, mark = ''): string[] {
  const all = items.map((x) => namesOf(x, zh, zone));
  const names = all.map(([name], i) => {
    const same = all.filter((x) => x[0] === name);
    if (same.length === 1) return name;
    return all[i].find((x, n) => n > 0 && same.filter((y) => y[n] === x).length === 1) ?? name;
  });
  return names.map((x, i) => `${mark}${x}${names.indexOf(x) === names.lastIndexOf(x) ? '' : names.slice(0, i + 1).filter((y) => y === x).length}`);
}

export const BUTTON = {
  done: { zh: '做完了', en: 'Done' },
  hour: { zh: '晚一小时', en: 'In 1 hour' },
  tomorrow: { zh: '明天再说', en: 'Tomorrow' },
  quiet: { zh: '别再催', en: 'Stop nudging' },
  all: { zh: '都做完了', en: 'All done' },
} as const;
export const MARK = '✓ ';
/** 一条消息最多六个按钮，留一个给“都做完了” */
export const MAX_NAMED = 5;
const say = (key: keyof typeof BUTTON, zh: boolean) => BUTTON[key][zh ? 'zh' : 'en'];

/** 按钮里带上是哪一次的：旧按钮完不成新的一次 */
export const tapOf = (letter: string, item: Item) => `t:${letter}:${item.id}:${(item.occurrenceAt ?? 0).toString(36)}`;

export function callButtons(items: Item[], zh: boolean, zone: string): ReplyButton[] {
  if (items.length === 1) {
    const [item] = items;
    return [
      { text: say('done', zh), data: tapOf('d', item) },
      { text: say('hour', zh), data: tapOf('h', item) },
      { text: say('tomorrow', zh), data: tapOf('m', item) },
      ...(item.nag === 'on' ? [{ text: say('quiet', zh), data: tapOf('q', item) }] : []),
    ];
  }
  const shown = items.slice(0, MAX_NAMED);
  const names = nameButtons(shown, zh, zone, MARK);
  const batch = items[0].batch;
  return [...shown.map((item, i) => ({ text: names[i], data: tapOf('d', item) })), ...(batch ? [{ text: say('all', zh), data: `t:a:${batch}` }] : [])];
}
