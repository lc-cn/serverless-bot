import { zonedTime } from '@/lib/shared/schedule-time';
import { closeAsk, createAsk, latestAsk } from '../asks';
import { addItem } from '../items';
import type { Ctx, Doing, Feature, Said, Tool } from '../registry';
import type { Action } from '../turns';
import { NOTICE_READY } from './config';
import { addDays, isDay } from './dates';
import { executeKeep, keepExternal, keepTools, readKeep } from './keep';
import { mark, present, readAnswer, remindAt, sayTime, textOf, todayIn, type Entry, type NoticeList } from './list';
import { readNotice } from './notice';

/** 转给它、记下来 */

/** 一份等他确认的清单。done 是已经设好的第几件 */
type Pending = { list: NoticeList; source: string; done: number[]; masked?: boolean };
const pendingOf = (from: Record<string, unknown>): Pending | null => (from.list ? { list: from.list as NoticeList, source: String(from.source ?? ''), done: (from.done as number[] | undefined) ?? [], ...(from.masked ? { masked: true } : {}) } : null);

async function pending(personId: string): Promise<(Pending & { ask: string }) | null> {
  const ask = await latestAsk(personId);
  const found = ask && pendingOf(ask.common);
  return found && { ...found, ask: ask.id };
}

/** 列出来给他点。没有东西存下来，只有按钮后面的那份清单 */
async function showList({ person, op, zh }: Doing, { list, source, done, masked }: Pending, say = ''): Promise<Said> {
  const { text, choices } = present(list, done, { zone: person.timezone, now: Date.now(), zh, masked });
  return { text: [say, text].filter(Boolean).join('\n\n'), buttons: await createAsk(person.id, op, choices, { common: { list, source, done } }) };
}

/** 存成待办。同一个 op 重来时，一件都不会多 */
async function setThem(doing: Doing, action: Action, { list, source, done }: Pending): Promise<Said> {
  const { person, op, zh } = doing;
  const now = Date.now();
  const today = todayIn(person.timezone, now);
  if (typeof action.day === 'string') {
    const entry = list.entries[Number(action.index)];
    // 换了日期，AI 照原来那天算的提醒时间就不对了
    list.entries[Number(action.index)] = { what: entry.what, kind: entry.kind, time: entry.time, day: action.day };
  }
  const pick = (action.pick as number[]).filter((i) => !done.includes(i) && list.entries[i] && !list.entries[i].ask);
  const lines: string[] = [];
  let full = false;
  for (const i of pick) {
    const entry = list.entries[i];
    const time = remindAt(entry, person.timezone, now);
    const item = await addItem(person.id, `${op}:${i}`, { kind: 'todo', text: textOf(entry, today, zh), source, occurrenceAt: time, remindAt: time, nag: 'once' });
    if (!item) {
      full = true;
      break;
    }
    const when = item.remindAt
      ? zh ? `${sayTime(item.remindAt, person.timezone, now, zh)} 叫你` : `reminder ${sayTime(item.remindAt, person.timezone, now, zh)}`
      : entry.day ? (zh ? '快到了，不再叫你' : 'too soon for a reminder') : zh ? '没写日期，不叫你' : 'no date, no reminder';
    lines.push(`${mark(i)} ${item.text}${zh ? '，' : ', '}${when}`);
  }
  const text = [
    ...(lines.length ? [zh ? `设好了 ${lines.length} 件：` : `Set ${lines.length}:`, ...lines] : []),
    ...(full ? [zh ? '要做的太多了，剩下的没有设。先做完或删掉一些。' : 'Your list is full, so the rest were not set. Finish or delete some first.'] : []),
  ].join('\n');
  const settled = [...done, ...pick];
  const left = list.entries.some((e, i) => e.ask && !settled.includes(i));
  if (full || !left) return { text };
  return showList(doing, { list, source, done: list.entries.flatMap((e, i) => (e.ask ? [] : [i])) }, text);
}

const changeList: Tool = {
  name: 'change_list',
  description: '改刚才从通知里列出来、他还没点“设好”的清单：换日期、换几点叫、去掉几件。改完会重新列给他点。已经设好的不用这个。',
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
  kind: 'write',
  async run({ person }, { changes }) {
    const now = await pending(person.id);
    if (!now) return { say: '现在没有等他确认的清单。' };
    const entries: (Entry | null)[] = [...now.list.entries];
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
        next.day = x.day;
        delete next.ask;
        delete next.remind;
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
    if (!left.length) return { actions: [{ do: 'n.drop', ask: now.ask }] };
    return { actions: [{ do: 'n.list', list: { entries: left, past: [], more: [] }, source: now.source, done: [], ask: now.ask }] };
  },
};

export const notes: Feature = {
  key: 'n',
  async read(ctx: Ctx) {
    const now = NOTICE_READY ? await pending(ctx.person.id) : null;
    const answer = now && readAnswer(ctx.text, now.list, now.done, todayIn(ctx.person.timezone, Date.now()));
    if (answer) return { actions: [{ do: 'n.set', ...answer, list: now.list, source: now.source, done: now.done, ask: now.ask }] };
    return readKeep(ctx);
  },
  async readExternal(ctx) {
    return (await keepExternal(ctx)) ?? (NOTICE_READY ? readNotice(ctx) : null);
  },
  prompt: () =>
    NOTICE_READY
      ? '他转来通知时由程序列成清单，不归你管；他要改刚列的清单用 change_list。'
      : '现在还不能从转来的通知和图片里设提醒。遇到时请他自己说一句，例如“周三晚上八点提醒我带彩笔”。',
  tools: () => [...keepTools(), ...(NOTICE_READY ? [changeList] : [])],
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
