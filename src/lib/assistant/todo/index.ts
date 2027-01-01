import { getItem, type Item } from '../items';
import type { Ctx, Feature, Reminding } from '../registry';
import type { Plan } from '../turns';
import { callButtons, execute, setOf, staleText, type TodoAction } from './actions';
import { openTodos } from './find';
import { guessTodo } from './guess';
import { readTodo } from './rules';
import { afterCall, doneChange, laterChange, nagChange, putOff, tomorrowOf } from './timing';
import { HOUR, MINUTE } from './time';
import { todoPrompt, todoTools } from './tools';

/** 提醒：一句话设好，到点叫他，没理会再叫一次 */

/** 晚了这么久才发的，写明晚了多久 */
export const LATE_MS = 5 * MINUTE;

async function tap(ctx: Ctx, data: string): Promise<Plan> {
  const { person, zh } = ctx;
  const zone = person.timezone;
  const now = Date.now();
  const plan = (...actions: TodoAction[]) => ({ actions }) as unknown as Plan;
  const say = (text: string): Plan => ({ actions: [], say: text });
  const done = (item: Item) => setOf(item, 'done', doneChange(item, zone, now));
  const [what, id, occ] = data.split(':');
  if (what === 'a') {
    const items = (await openTodos(person.id)).filter((x) => x.batch === id);
    return items.length ? plan(...items.map(done)) : say(zh ? '这条消息后面又叫过或改过了。请点最新那条，或者直接说“都做完了”。' : 'These have been called again or changed since. Use the latest message, or say “all done”.');
  }
  const item = id ? await getItem(person.id, id) : null;
  if (!item) return say(zh ? '这条已经删掉了。' : 'This one was already deleted.');
  if (item.state === 'done' || occ !== (item.occurrenceAt ?? 0).toString(36)) return say(staleText(item, zone, now, zh));
  switch (what) {
    case 'd':
      return plan(done(item));
    case 'h':
      return plan(setOf(item, 'later', putOff(item, zone, now, HOUR)));
    case 'm':
      return plan(setOf(item, 'later', laterChange(item, tomorrowOf(item, zone, now), zone, now)));
    case 'q':
      return plan(setOf(item, 'nag', nagChange(item, 'off', zone, now)));
    default:
      return say(zh ? '这个按钮过期了。' : 'This button has expired.');
  }
}

export const todo: Feature & Reminding = {
  key: 't',
  read: readTodo,
  guess: guessTodo,
  tap,
  prompt: todoPrompt,
  tools: todoTools,
  async execute(doing, action) {
    // 照着通知设的那几条，名字是别人写的。先看再做：删掉以后就查不到了
    const named = typeof action.id === 'string' ? await getItem(doing.person.id, action.id) : null;
    const theirs = action.do === 't.list' || action.do === 't.ask' ? (await openTodos(doing.person.id)).some((x) => x.source !== null) : named !== null && named.source !== null;
    const said = await execute(doing, action);
    return theirs ? { ...said, external: true } : said;
  },
  advance: afterCall,
  compose(items, person, now) {
    const zh = items.some((x) => /\p{Script=Han}/u.test(x.text ?? '')) || items.every((x) => x.text === null);
    /** 按时叫过、没理会，又到了再叫的时候 */
    const isAgain = ({ dueAt, occurrenceAt }: Item) => dueAt !== null && occurrenceAt !== null && dueAt > occurrenceAt;
    const line = ({ text, dueAt, occurrenceAt }: Item) => {
      // 停机时错过好几次的，只算最近那次晚了多久
      const due = Math.max(dueAt ?? now, occurrenceAt !== null && occurrenceAt <= now ? occurrenceAt : 0);
      const minutes = Math.round((now - due) / MINUTE);
      const late = minutes * MINUTE < LATE_MS ? '' : zh ? `（晚了${minutes < 60 ? `${minutes}分钟` : `${Math.round(minutes / 60)}小时`}）` : ` (${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`} late)`;
      return `${text ?? (zh ? '有一条提醒读不出来了，请到网页上看' : 'A reminder could not be read. Please check the website')}${late}`;
    };
    const buttons = callButtons(items, zh, person.timezone);
    if (items.length > 1) {
      const missed = items.filter((x) => !isAgain(x));
      const again = items.filter(isAgain);
      const part = (title: string, some: Item[], say: (x: Item) => string) => (some.length ? [title, ...some.map((x) => `· ${say(x)}`)] : []);
      const text = [...part(zh ? '刚才没能准时叫你：' : 'I could not remind you on time:', missed, line), ...part(zh ? '再叫你一次：' : 'Again:', again, (x) => x.text ?? line(x))].join('\n');
      return { text: `⏰ ${text}`, buttons };
    }
    return { text: `⏰ ${isAgain(items[0]) ? (zh ? '再叫你一次：' : 'Again: ') : ''}${line(items[0])}`, buttons };
  },
};
