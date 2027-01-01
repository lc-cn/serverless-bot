import { zonedTime } from '@/lib/shared/schedule-time';
import { askIdOf, closeAsk, createAsk, latestAsk } from '../asks';
import { addItem } from '../items';
import type { Ctx, Doing, Feature, Said, Tool } from '../registry';
import { calledSince } from '../todo/find';
import { readTodo } from '../todo/rules';
import { sayTime } from '../todo/time';
import { eventKey, justBefore, type Action } from '../turns';
import { NOTICE_READY } from './config';
import { addDays, isDay } from './dates';
import { executeKeep, keepExternal, keepTools, readKeep } from './keep';
import { clearOnes, mark, present, readAnswer, remindAt, sayDay, settle, textOf, todayIn, type Entry, type NoticeList } from './list';
import { readNotice } from './notice';

/** 转给它、记下来 */

/** 一份等他确认的清单。done 是已经设好的第几件 */
type Pending = { list: NoticeList; source: string; done: number[]; masked?: boolean };
const pendingOf = (from: Record<string, unknown>): Pending | null => (from.list ? { list: from.list as NoticeList, source: String(from.source ?? ''), done: (from.done as number[] | undefined) ?? [], ...(from.masked ? { masked: true } : {}) } : null);

async function pending(personId: string): Promise<(Pending & { ask: string; at: number }) | null> {
  const ask = await latestAsk(personId, { open: true });
  const found = ask && pendingOf(ask.common);
  return found && { ...found, ask: ask.id, at: ask.createdAt };
}

/** 那份清单是不是刚说的上一句。中间聊过别的、又到点叫过他，“明天”“好的”就不是在回答它 */
async function isJustListed({ person, event }: Ctx, { ask, at }: { ask: string; at: number }): Promise<boolean> {
  if (await calledSince(person.id, at)) return false;
  const before = await justBefore(person.id, eventKey(event.id));
  return before !== null && Array.from({ length: 4 }, (_, i) => askIdOf(person.id, `${before.event}:${i}`)).includes(ask);
}

/** 列出来给他点。没有东西存下来，只有按钮后面的那份清单 */
async function showList({ person, op, zh }: Doing, { list, source, done, masked }: Pending, say = ''): Promise<Said> {
  const { text, choices } = present(list, done, { zone: person.timezone, now: Date.now(), zh, masked });
  return { text: [say, text].filter(Boolean).join('\n\n'), buttons: await createAsk(person.id, op, choices, { common: { list, source, done } }), external: true };
}

/** 存成待办。同一个 op 重来时，一件都不会多 */
async function setThem(doing: Doing, action: Action, { list, source, done }: Pending): Promise<Said> {
  const { person, op, zh } = doing;
  const now = Date.now();
  const today = todayIn(person.timezone, now);
  if (typeof action.day === 'string') {
    list.entries[Number(action.index)] = settle(list.entries[Number(action.index)], action.day);
  }
  const pick = (action.pick as number[]).filter((i) => !done.includes(i) && list.entries[i] && !list.entries[i].ask);
  const lines: string[] = [];
  const silent: string[] = [];
  let full = false;
  for (const i of pick) {
    const entry = list.entries[i];
    const time = remindAt(entry, person.timezone, now);
    const item = await addItem(person.id, `${op}:${i}`, { kind: 'todo', text: textOf(entry, today, zh), source, occurrenceAt: time, remindAt: time, nag: 'once' });
    if (!item) {
      full = true;
      break;
    }
    if (item.remindAt) lines.push(`${mark(i)} ${item.text}${zh ? '，' : ', '}${zh ? `${sayTime(item.remindAt, person.timezone, now, zh)} 叫你` : `reminder ${sayTime(item.remindAt, person.timezone, now, zh)}`}`);
    else silent.push(`${mark(i)} ${item.text}${entry.day ? (zh ? '，马上就到，现在就去办吧' : ', very soon, please do it now') : ''}`);
  }
  const text = [
    ...(lines.length ? [zh ? `设好了 ${lines.length} 件：` : `Set ${lines.length}:`, ...lines] : []),
    ...(silent.length ? [zh ? '只记在“要做的”里，不会叫你：' : 'On your list, without a reminder:', ...silent] : []),
    ...(full ? [zh ? '要做的太多了，剩下的没有设。先做完或删掉一些。' : 'Your list is full, so the rest were not set. Finish or delete some first.'] : []),
  ].join('\n');
  const settled = [...done, ...pick, ...((action.drop as number[] | undefined) ?? [])];
  const left = list.entries.some((e, i) => e.ask && !settled.includes(i));
  if (full || !left) return { text: text || (zh ? '好，没有设。' : 'OK, nothing was set.'), external: true };
  return showList(doing, { list, source, done: [...new Set([...settled, ...clearOnes(list)])] }, text);
}

/** 同一轮里改了几次，合成一份 */
const drafts = new WeakMap<Ctx, { action: Action; entries: (Entry | null)[] }>();

const seeList: Tool = {
  name: 'see_list',
  description: '看刚才从通知里列出来、他还没点“设好”的清单。',
  parameters: { type: 'object', properties: {} },
  kind: 'look',
  async run({ person }) {
    const now = await pending(person.id);
    if (!now) return { say: '现在没有等他确认的清单。' };
    return { say: JSON.stringify(now.list.entries.flatMap((e, i) => (now.done.includes(i) ? [] : [{ n: i + 1, what: e.what, day: e.day, time: e.time, ...(e.ask ? { 还没定: e.ask } : {}) }]))), external: true };
  },
};

const changeList: Tool = {
  name: 'change_list',
  description: '改 see_list 看到的清单：换日期、换几点叫、去掉几件。改完会重新列给他点，所以不会直接设上。已经设好的不用这个。',
  parameters: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            n: { type: 'integer', description: '第几件，从 1 开始' },
            drop: { type: 'boolean', description: '不要这件' },
            day: { type: 'string', description: '改成哪天，YYYY-MM-DD' },
            time: { type: 'string', description: '那件事几点，HH:mm' },
            remind: { type: 'string', description: '什么时候叫他，YYYY-MM-DD HH:mm' },
            days_before: { type: 'integer', description: '提前几天叫他' },
          },
          required: ['n'],
        },
      },
    },
    required: ['changes'],
  },
  // 只会重新列一遍，由他点
  kind: 'suggest',
  async run(ctx, { changes }) {
    const { person } = ctx;
    const now = await pending(person.id);
    if (!now) return { say: '现在没有等他确认的清单。' };
    const draft = drafts.get(ctx);
    const entries: (Entry | null)[] = [...(draft?.entries ?? now.list.entries)];
    for (const raw of Array.isArray(changes) ? changes : []) {
      const x = raw as Record<string, unknown>;
      const i = Number(x.n) - 1;
      const entry = entries[i];
      if (!entry || now.done.includes(i)) return { say: `没有第 ${x.n} 件。` };
      if (x.drop === true) {
        entries[i] = null;
        continue;
      }
      const next: Entry = { ...entry };
      if (x.day !== undefined) {
        if (typeof x.day !== 'string' || !isDay(x.day)) return { say: 'day 要写成 YYYY-MM-DD。' };
        Object.assign(next, { remind: undefined }, settle(next, x.day));
        delete next.ask;
      }
      if (typeof x.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)) next.time = x.time;
      if (typeof x.days_before === 'number' && x.days_before >= 0) {
        if (!next.day) return { say: `第 ${x.n} 件还不知道是哪天，先问他。` };
        next.remind = `${addDays(next.day, -x.days_before)} ${typeof x.remind === 'string' && /\d\d:\d\d$/.test(x.remind) ? x.remind.slice(-5) : x.days_before ? '20:00' : '09:00'}`;
      } else if (typeof x.remind === 'string') {
        if (!/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/.test(x.remind) || !isDay(x.remind.slice(0, 10))) return { say: 'remind 要写成 YYYY-MM-DD HH:mm。' };
        next.remind = x.remind;
      }
      if (next.remind && !next.day) return { say: `第 ${x.n} 件还不知道是哪天，先问他。` };
      if (next.remind && remindAt(next, person.timezone, Date.now()) !== zonedTime(next.remind.slice(0, 10), next.remind.slice(11), person.timezone)) return { say: '叫他的时间已经过了，或者在那件事之后，请问他。' };
      entries[i] = next;
    }
    const left = entries.filter((e, i): e is Entry => e !== null && !now.done.includes(i));
    const action: Action = left.length ? { do: 'n.list', list: { entries: left, past: [], more: [] }, source: now.source, done: [], ask: now.ask } : { do: 'n.drop', ask: now.ask };
    if (draft) {
      for (const key of Object.keys(draft.action)) delete draft.action[key];
      Object.assign(draft.action, action);
      draft.entries = entries;
      return { say: '收到，最后由程序重新列给他。' };
    }
    drafts.set(ctx, { action, entries });
    return { actions: [action] };
  },
};

export const notes: Feature = {
  key: 'n',
  async read(ctx: Ctx) {
    const now = NOTICE_READY ? await pending(ctx.person.id) : null;
    const today = todayIn(ctx.person.timezone, Date.now());
    const answer = now && readAnswer(ctx.text, now.list, now.done, today, await isJustListed(ctx, now));
    if (answer && 'past' in answer) {
      const say = ctx.zh ? `${sayDay(answer.past, today, true)} 已经过了。` : `${sayDay(answer.past, today, false)} has passed.`;
      return { actions: [{ do: 'n.list', list: now!.list, source: now!.source, done: now!.done, ask: now!.ask, say }] };
    }
    if (answer && 'none' in answer) return { actions: [{ do: 'n.drop', ask: now!.ask, done: now!.done }] };
    if (answer) return { actions: [{ do: 'n.set', ...answer, list: now!.list, source: now!.source, done: now!.done, ask: now!.ask }] };
    return readKeep(ctx);
  },
  async readExternal(ctx) {
    // QQ 这些说不清引用的是谁的话：引用“⏰ 开会”说“晚一小时”，是在答提醒。引用的字只用来找是哪一条
    if (!ctx.event.forwarded && ctx.quoted && !ctx.quoted.ours && /^\s*⏰/.test(ctx.quoted.text) && ctx.text.length <= 40) {
      const answer = await readTodo({ ...ctx, quoted: { ...ctx.quoted, ours: true } });
      if (answer) return answer;
    }
    return (await keepExternal(ctx)) ?? (NOTICE_READY ? readNotice(ctx) : null);
  },
  prompt: () =>
    NOTICE_READY
      ? '他转来通知时由程序列成清单，不归你管；他说到刚列的清单时，先用 see_list 看，再用 change_list 改。'
      : '现在还不能从转来的通知和图片里设提醒。遇到时请他自己说一句，例如“周三晚上八点提醒我带彩笔”。',
  tools: () => [...keepTools(), ...(NOTICE_READY ? [seeList, changeList] : [])],
  async execute(doing, action) {
    const { person, op, zh } = doing;
    // 用说的来回答时，那份清单的按钮不能再点
    if (action.ask !== undefined && !(await closeAsk(person.id, String(action.ask), op))) return { text: zh ? '这份清单已经点过了。' : 'You already answered that list.' };
    if (action.do === 'n.drop') return { text: (action.done as number[] | undefined)?.length ? (zh ? '好，剩下的没有设。' : 'OK, I left the rest.') : zh ? '好，没有设。' : 'OK, nothing was set.' };
    const list = pendingOf(action);
    if (action.do === 'n.list') return showList(doing, list!, String(action.say ?? ''));
    if (action.do === 'n.set') return setThem(doing, action, list!);
    return executeKeep(doing, action);
  },
};
