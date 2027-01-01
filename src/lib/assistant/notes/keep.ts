import { createAsk } from '../asks';
import { addItem, changeItem, deleteItem, getItem, listItems, type Item } from '../items';
import type { Ctx, Doing, Said, Tool } from '../registry';
import { findSecret } from '../secrets';
import { recentTalk, eventKey, type Action, type Plan } from '../turns';
import { plain } from './dates';
import { oneLine, sayDay, todayIn } from './list';

/** 记下来，以后问得到。存的是他的原话，不改写 */

export const MAX_NOTE = 6000;
const MAX_SHOWN = 5;
const JUST_SAID_MS = 2 * 60_000;

const SAVE = /^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:记一下|记下来|记下|记住|记个|记一条|记录一下|存一下|保存一下|记着)(?!了|没|吗|的)[,，:：。!！\s]*([\s\S]*)$/;
const SAVE_EN = /^(?:please )?(?:note(?: down)?|remember|save this|make a note)(?: that|:|,)?(?:\s+([\s\S]*))?$/i;
/** 要到点叫他的归提醒管 */
const REMIND = /提醒|叫我|喊我|别忘|到时候|remind/i;
const LIST = /^(?:(?:看看|看一下|列出|列一下)?我?(?:都|之前|以前)?记(?:了|过|下了?)(?:些|哪些)?(?:什么|啥|东西)?(?:东西)?|(?:看看|看一下|列出|我的|所有|全部)(?:我的|所有|全部)?(?:笔记|记录|记下的(?:东西)?))(?:有哪些)?[?？。]?$/;
const LIST_EN = /^(?:(?:show|list) )?(?:me )?(?:all )?my notes[?.]?$/i;
const QUESTION = /(?:是多少|多少|是什么|是啥|什么|在哪里?|在哪儿|放哪里?了?|放在哪里?了?|放哪儿了?|是哪个|几号|呢)[?？。]?$|^(?:查|找)(?:一下|下)?|^(?:what(?:’|')?s|what is|where(?:’|')?s|where is|find) /i;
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

function show(notes: Item[], ctx: Pick<Ctx, 'person' | 'zh'>, max = 1000): string {
  const { timezone } = ctx.person;
  const today = todayIn(timezone, Date.now());
  return notes
    .map(({ text, createdAt }) => {
      const day = sayDay(todayIn(timezone, createdAt), today, ctx.zh, false);
      return `${oneLine(text ?? (ctx.zh ? '（这条读不出来了）' : '(unreadable)'), max)}${ctx.zh ? `（${day}记的）` : ` (saved ${day})`}`;
    })
    .join('\n');
}

const save = (text: string, external: boolean): Plan => ({ actions: [{ do: 'n.save', text, external }] });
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
  if (LIST.test(text) || LIST_EN.test(text)) {
    const notes = await listItems(ctx.person.id, 'note');
    if (!notes.length) return { actions: [], say: ctx.zh ? '还没有记过什么。' : 'You have no notes yet.' };
    const shown = notes.slice(0, 10);
    ctx.external ||= shown.some(isExternal);
    const more = notes.length > shown.length ? (ctx.zh ? `\n一共 ${notes.length} 条，其余的在网页的“助手”里。` : `\n${notes.length} in total. See the rest in the Assistant tab on the website.`) : '';
    return { actions: [], say: show(shown, ctx, 60) + more };
  }
  if (!QUESTION.test(text) || text.length > 30) return null;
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
    return content ? save(content, true) : { actions: [], say: cannotKeep(zh) };
  }
  const before = (await recentTalk(person.id, eventKey(event.id), JUST_SAID_MS)).filter((t) => t.role === 'user').at(-1);
  if (!before || wanted(before.text) !== '') return null;
  return text ? save(text, true) : { actions: [], say: cannotKeep(zh) };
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
      return { text: `${zh ? '记下了：' : 'Saved: '}${oneLine(item.text ?? '', 100)}${cut}` };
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
      return { text: `${zh ? '要删掉这条吗？' : 'Delete this note?'}\n${oneLine(item.text ?? '', 200)}`, buttons };
    }
    case 'n.delete':
      await deleteItem(person.id, id);
      return { text: zh ? '删掉了。' : 'Deleted.' };
    default:
      return { text: zh ? '好，还留着。' : 'OK, I kept it.' };
  }
}
