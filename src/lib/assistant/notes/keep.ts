import { findLinks } from '@/lib/groups/text';
import { createAsk } from '../asks';
import { addItem, changeItem, deleteItem, getItem, listItems, type Item } from '../items';
import type { Ctx, Doing, Said, Tool } from '../registry';
import { findSecret } from '../secrets';
import { calledSince } from '../todo/find';
import { readTodo } from '../todo/rules';
import { sayTime } from '../todo/time';
import { eventKey, justBefore, type Action, type Plan } from '../turns';
import { datesIn, plain, timesIn } from './dates';
import { oneLine, remindAt, sayDay, todayIn, type Entry } from './list';

/** 记下来，以后问得到。存的是他的原话，不改写 */

export const MAX_NOTE = 6000;
const MAX_SHOWN = 5;
const JUST_SAID_MS = 2 * 60_000;

const SAVE = /^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:记一下|记下来|记下|记住|记个账?|记一条|记录一下|存一下|保存一下|记着)(?!来|了|没|吗|的|点)(?:吧(?=[,，。!！\s]|$))?[,，:：。!！\s]*([\s\S]*)$/;
const SAVE_EN = /^(?!.*\?\s*$)(?:please )?(?:note(?: down)?|remember|save this|make a note)(?! (?:to|me|when|how|what|who|where|why|if)\b)(?: that|:|,)?(?:\s+([\s\S]*))?$/i;
/** “这个链接存一下 https://…” */
const SAVE_THIS = /^(?:请|帮我)?(?:把)?(?:这个|这条|这段)?(?:链接|网址|地址|内容)?(?:帮我)?(?:存|收藏|记|保存)(?:一下|下来|着|起来)?[:：]?$/;
const DID_YOU = /^(?:你)?(?:都)?(?:记|存)(?:下来?|住|好|上)?了?(?:吗|没有?|没)[?？]?$/;
/** 要到点叫他的归提醒管 */
const REMIND = /提醒|叫我|喊我|别忘|到时候|remind/i;
const LIST = /^(?:(?:看看|看一下|列出|列一下)?我?(?:都|之前|以前)?记(?:了|过|下了?)(?:些|哪些)?(?:什么|啥|东西)?(?:东西)?|(?:看看|看一下|列出|我的|所有|全部)(?:我的|所有|全部)?(?:笔记|记录|记下的(?:东西)?))(?:有哪些)?[?？。]?$/;
const LIST_EN = /^(?:(?:show|list) )?(?:me )?(?:all )?my notes[?.]?$/i;
const QUESTION = /(?:是多少|多少|是什么|是啥|什么|在哪里?|在哪儿|放哪里?了?|放在哪里?了?|放哪儿了?|是哪个)[?？。]?$|^(?:查|找)(?:一下|下)?|^(?:what(?:’|')?s|what is|where(?:’|')?s|where is|find) /i;
const NEVER_MIND = /^(?:算了|取消|不记了|不用了|不用记了?|没事了?|没什么|never ?mind|cancel|no|nothing)(?:吧)?[。.!！~～]*$/i;
const SMALL_TALK = /^(?:好的?|好呀|嗯+|哦+|行|可以|知道了|收到|谢谢(?:你|您|啦|了)?|多谢|辛苦了|你好|在吗|哈+|稍等|等一?下|等会儿?|(?:我)?(?:已经)?(?:做|弄|办|搞)?(?:完|好)了|(?:改成|改到|换成|推迟|提前).{1,10}|(?:再)?[晚早过](?:半|[一两二三]|\d{1,2})?(?:点儿?|会儿?|个?小时|分钟|天)(?:再说|吧)?|.{1,6}(?:分钟|小时|天)后|ok(?:ay)?|thanks?(?: you)?|hi|hello|wait|done)[。.!！~～]*$/i;
/** 问的是要做什么，归提醒管 */
const TODO = /[有要做干](?:些|点)?(?:什么|啥)[?？。]?$/;
const FILLER = /^(?:查|找)(?:一下|下)?|^(?:what(?:’|')?s|what is|where(?:’|')?s|where is|find) (?:my |the )?|请问|帮我|我的|我|那个|之前|上次|记的|记过|是多少|多少|是什么|是啥|什么|在哪里?|在哪儿|放在?哪里?了?|放哪儿了?|是哪个|几号|号码|[的是呢吗了啊?？。,，!！\s]/gi;

const flat = (text: string) => plain(text).toLowerCase().replace(/[\s\p{P}]+/gu, '');
/** 从别人那里转来的，给 AI 看时要当成资料 */
const isExternal = (note: Item) => note.source !== null;

/** 一个个两字的片段有多少在里面，0 到 1 */
function score(query: string, text: string): number {
  if (text.includes(query)) return 1;
  const parts = Array.from({ length: Math.max(1, query.length - 1) }, (_, i) => query.slice(i, i + 2));
  return parts.filter((x) => text.includes(x)).length / parts.length;
}

/** 最像的在前，一样像的新的在前 */
export function searchNotes(notes: Item[], query: string): Item[] {
  const wanted = flat(query);
  if (!wanted) return [];
  return notes
    .map((note) => ({ note, score: note.text === null ? 0 : score(wanted, flat(note.text)) }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SHOWN)
    .map((x) => x.note);
}

/** 网页上找：里面有这些字的，新的在前 */
export function filterNotes(notes: Item[], query: string): Item[] {
  const words = query.trim().toLowerCase();
  return words ? notes.filter((x) => x.text?.toLowerCase().includes(words)) : notes;
}

/** 几条放在一起时写上几点，分得清哪条新 */
function show(notes: Item[], ctx: Pick<Ctx, 'person' | 'zh'>, max = 1000): string {
  const { timezone } = ctx.person;
  const today = todayIn(timezone, Date.now());
  return notes
    .map(({ text, createdAt }) => {
      const day = notes.length > 1 ? sayTime(createdAt, timezone, Date.now(), ctx.zh) : sayDay(todayIn(timezone, createdAt), today, ctx.zh, false);
      return `${oneLine(text ?? (ctx.zh ? '（这条读不出来了）' : '(unreadable)'), max)}${ctx.zh ? `（${day}记的）` : ` (saved ${day})`}`;
    })
    .join('\n');
}

const save = (text: string, external: boolean, masked = false): Plan => ({ actions: [{ do: 'n.save', text, external, ...(masked ? { masked } : {}) }] });
const askWhat = (zh: boolean): Plan => ({ actions: [], say: zh ? '要记什么？直接发给我，比如“记一下，快递码 5-2-3017”。' : 'What should I save? For example: “note: locker code 5-2-3017”.' });

/** 他说“记一下……”时，后面的原话；没说返回 null */
const wanted = (text: string): string | null => {
  const found = (SAVE.exec(text.trim()) ?? SAVE_EN.exec(text.trim()))?.[1];
  return found === undefined && !SAVE_EN.test(text.trim()) ? null : (found ?? '').trim();
};

/** 不经过 AI 的几种说法 */
export async function readKeep(ctx: Ctx): Promise<Plan | null> {
  const text = ctx.text.trim();
  const note = wanted(text);
  if (note !== null) {
    if (REMIND.test(note)) return null;
    if (note) return save(note, false);
    // 回复了助手自己的一句话，说“记一下”
    return ctx.quoted?.text ? save(ctx.quoted.text, true) : askWhat(ctx.zh);
  }
  const before = await justBefore(ctx.person.id, eventKey(ctx.event.id), JUST_SAID_MS);
  // 上一句只说了“记一下”，我们问他要记什么
  if (text && before?.text && wanted(before.text) === '' && !REMIND.test(text) && !QUESTION.test(text) && !(await calledSince(ctx.person.id, before.at))) {
    if (NEVER_MIND.test(text)) return { actions: [], say: ctx.zh ? '好，不记了。' : 'OK, nothing saved.' };
    // 说的是提醒那边的事，或者只是客气一句，就不是要记的内容
    const other = await readTodo(ctx);
    if (other) return other;
    if (!SMALL_TALK.test(text)) return save(text, false);
  }
  if (DID_YOU.test(text)) {
    const [last] = await listItems(ctx.person.id, 'note');
    if (!last) return null;
    ctx.external ||= isExternal(last);
    return { actions: [], say: `${ctx.zh ? '最近记下的是：' : 'The latest note is:'}\n${show([last], ctx, 200)}` };
  }
  if (LIST.test(text) || LIST_EN.test(text)) {
    const notes = await listItems(ctx.person.id, 'note');
    if (!notes.length) return { actions: [], say: ctx.zh ? '还没有记过什么。' : 'You have no notes yet.' };
    const shown = notes.slice(0, 10);
    ctx.external ||= shown.some(isExternal);
    const more = notes.length > shown.length ? (ctx.zh ? `\n一共 ${notes.length} 条，其余的在网页的“助手”里。` : `\n${notes.length} in total. See the rest in the Assistant tab on the website.`) : '';
    return { actions: [], say: show(shown, ctx, 60) + more };
  }
  if (!QUESTION.test(text) || TODO.test(text) || text.length > 30) return null;
  const query = flat(text.replace(FILLER, ''));
  if (query.length < 2) return null;
  const notes = (await listItems(ctx.person.id, 'note')).filter((x) => x.text && flat(x.text).includes(query)).slice(0, MAX_SHOWN);
  if (!notes.length) return null;
  ctx.external ||= notes.some(isExternal);
  return { actions: [], say: show(notes, ctx) };
}

/** 有别人写的内容时，只有他自己明说“记一下”才记：写在开头，或者刚说完就转过来 */
export async function keepExternal(ctx: Ctx): Promise<Plan | null> {
  const { event, person, zh } = ctx;
  const text = ctx.text.trim();
  const quoted = ctx.quoted && !ctx.quoted.ours ? ctx.quoted.text.trim() : '';
  const own = event.forwarded ? null : wanted(text);
  if (own !== null) {
    if (REMIND.test(own.slice(0, 40)) && !quoted) return null;
    const content = [own, quoted].filter(Boolean).join('\n');
    return content ? save(content, true, ctx.masked) : { actions: [], say: cannotKeep(zh) };
  }
  // 他自己写的话里去掉网址以后，只剩“这个链接存一下”
  const [link] = event.forwarded ? [] : findLinks(text);
  if (link && SAVE_THIS.test(text.replace(link.text, '').trim()) && text.trim() !== link.text) return save(link.text, true);
  const before = await justBefore(person.id, eventKey(event.id), JUST_SAID_MS);
  if (!before?.text || wanted(before.text) !== '') return null;
  return text ? save(text, true, ctx.masked) : { actions: [], say: cannotKeep(zh) };
}
const cannotKeep = (zh: boolean) => (zh ? '图片和文件我存不了，只能记文字。' : 'I can only save text, not pictures or files.');

export const keepTools = (): Tool[] => [
  {
    name: 'find_notes',
    description: '查他以前让你记下的东西。问到密码以外的号码、地址、放在哪里这些时先查。',
    parameters: { type: 'object', properties: { query: { type: 'string', description: '关键词' } }, required: ['query'] },
    kind: 'look',
    async run({ person }, { query }) {
      const notes = await listItems(person.id, 'note');
      if (!notes.length) return { say: '他还没有记过什么。' };
      const found = searchNotes(notes, String(query ?? ''));
      // 换了个叫法的，给他最近记的几条，由 AI 认
      const shown = found.length ? found : notes.slice(0, 20);
      const today = todayIn(person.timezone, Date.now());
      const rows = shown.map((x) => ({ id: x.id, 记于: sayDay(todayIn(person.timezone, x.createdAt), today, true, false), 内容: oneLine(x.text ?? '', found.length ? 500 : 60) }));
      return { say: `${found.length ? '' : '没有对得上的。最近记的是下面这些，也没有的话就说没记过。\n'}${JSON.stringify(rows)}`, external: shown.some(isExternal) };
    },
  },
  {
    name: 'save_note',
    description: '记下他要你记住的东西。要到点叫他的不用这个。',
    parameters: { type: 'object', properties: { text: { type: 'string', description: '他的原话，不改写，不漏数字' } }, required: ['text'] },
    kind: 'write',
    async run(_ctx, { text }) {
      const note = typeof text === 'string' ? text.trim() : '';
      if (!note) return { say: '没有内容。' };
      return findSecret(note) ? { say: '里面像是有证件号、银行卡号或密码，不能记。请他只记放在哪里。' } : { actions: save(note, false).actions };
    },
  },
  {
    name: 'change_note',
    description: '改一条记下的东西，先用 find_notes 找到编号。',
    parameters: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string', description: '改好以后的全文' } }, required: ['id', 'text'] },
    kind: 'write',
    async run({ person }, { id, text }) {
      const item = await getItem(person.id, String(id ?? ''));
      const note = typeof text === 'string' ? text.trim().slice(0, MAX_NOTE) : '';
      if (item?.kind !== 'note' || !note) return { say: '没有这一条。' };
      return findSecret(note) ? { say: '里面像是有证件号、银行卡号或密码，不能记。' } : { actions: [{ do: 'n.change', id: item.id, seq: item.seq, text: note }] };
    },
  },
  {
    name: 'delete_note',
    description: '删一条记下的东西，先用 find_notes 找到编号。会先给他看，由他点一下才删。',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    // 只会出一个确认按钮
    kind: 'suggest',
    async run({ person }, { id }) {
      const item = await getItem(person.id, String(id ?? ''));
      return item?.kind === 'note' ? { actions: [{ do: 'n.askDelete', id: item.id }] } : { say: '没有这一条。' };
    },
  },
];

/** 记的事写了以后的某一天：问他要不要到时候叫。两种读法的不提 */
function dated(text: string, zone: string): { entry: Entry; at: number } | null {
  const now = Date.now();
  const line = plain(text);
  const today = todayIn(zone, now);
  const found = datesIn(line, today, !/\p{Script=Han}/u.test(line));
  if (found.length !== 1 || found[0].days.length !== 1 || found[0].days[0] < today || text.length > 200) return null;
  const times = timesIn(line);
  const by = /^\s*(?:之)?(?:前|截止)/.test(line.slice(found[0].to)) || /\bby\b|\bdue\b/i.test(line);
  const entry: Entry = { what: oneLine(text, 200), kind: by || !times[0]?.sure ? 'by' : 'at', day: found[0].days[0], time: times.length === 1 && times[0].sure ? times[0].time : null };
  const at = remindAt(entry, zone, now);
  return at ? { entry, at } : null;
}

export async function executeKeep({ person, op, zh }: Doing, action: Action): Promise<Said> {
  const id = String(action.id ?? '');
  const gone = zh ? '这一条已经没有了。' : 'That note is already gone.';
  switch (action.do) {
    case 'n.save': {
      const text = String(action.text);
      const kept = text.slice(0, MAX_NOTE);
      const item = await addItem(person.id, op, { kind: 'note', text: kept, source: action.external ? kept : null });
      if (!item) return { text: zh ? '记得太多了，先到网页的“助手”里删掉一些。' : 'You have too many notes. Delete some in the Assistant tab on the website first.' };
      const cut = text.length > kept.length ? (zh ? '（太长，只记了前面一部分）' : ' (too long, only the first part was saved)') : '';
      const masked = action.masked ? (zh ? '\n像证件号、卡号或密码的已经去掉，没有记。' : '\nI left out what looked like an ID, card number or password.') : '';
      const saved = `${zh ? '记下了：' : 'Saved: '}${oneLine(item.text ?? '', 100)}${cut}${masked}`;
      const due = action.external ? null : dated(kept, person.timezone);
      if (!due) return { text: saved, external: action.external === true };
      const when = sayTime(due.at, person.timezone, Date.now(), zh);
      return {
        text: `${saved}\n${zh ? `只记下了，到点不会叫你。要叫的话点一下，${when} 叫你。` : `It is only saved. Tap below to be reminded ${when}.`}`,
        buttons: await createAsk(person.id, op, [{ text: zh ? '到时候叫我' : 'Remind me', actions: [{ do: 'n.remind', text: due.entry.what, at: due.at }] }]),
      };
    }
    case 'n.remind': {
      const at = Number(action.at);
      const past = at <= Date.now();
      const item = past ? null : await addItem(person.id, op, { kind: 'todo', text: String(action.text), occurrenceAt: at, remindAt: at, nag: 'once' });
      if (!item) return { text: past ? (zh ? '那个时间已经过了。' : 'That time has passed.') : zh ? '要做的太多了，没有设。先做完或删掉一些。' : 'Your list is full, so this was not set.' };
      return { text: zh ? `设好了，${sayTime(at, person.timezone, Date.now(), zh)} 叫你。` : `Set. I’ll remind you ${sayTime(at, person.timezone, Date.now(), zh)}.` };
    }
    case 'n.change': {
      const { result, item } = await changeItem(person.id, id, { seq: Number(action.seq), op }, { text: String(action.text) });
      if (result === 'gone') return { text: gone };
      if (result === 'changed') return { text: zh ? '这一条刚刚在别处改过，没有动它。请再说一次。' : 'That note was just changed elsewhere, so I left it. Please say it again.' };
      return { text: `${zh ? '改好了：' : 'Updated: '}${oneLine(item?.text ?? '', 200)}` };
    }
    case 'n.askDelete': {
      const item = await getItem(person.id, id);
      if (!item) return { text: gone };
      const buttons = await createAsk(person.id, op, [{ text: zh ? '删掉' : 'Delete', actions: [{ do: 'n.delete', id }] }, { text: zh ? '留着' : 'Keep it', actions: [{ do: 'n.keep' }] }], { lifeMs: 10 * 60_000 });
      return { text: `${zh ? '要删掉这条吗？' : 'Delete this note?'}\n${oneLine(item.text ?? '', 200)}`, buttons, external: isExternal(item) };
    }
    case 'n.delete':
      await deleteItem(person.id, id);
      return { text: zh ? '删掉了。' : 'Deleted.' };
    default:
      return { text: zh ? '好，还留着。' : 'OK, I kept it.' };
  }
}
