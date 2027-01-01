import { addDays, localOf, weekdayOf } from './time';
import { readWhen, type Said } from './zh';

/** 英文里常见的时间说法。先逐字认出来，换成中文里同样的说法，再由 zh.ts 算：上午下午、哪一天拿不准时两边一个规矩 */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const FULL = `(?:${DAYS.join('|')})`;
/** 简写的 sun、sat、wed 也是别的词，前面有 on、next 这些才算 */
const DAY = `(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?`;
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const NTH = '(\\d{1,2})(?:st|nd|rd|th)?';
const PART = '(morning|afternoon|evening|night)';
const PARTS: Record<string, string> = { morning: '早上', afternoon: '下午', evening: '晚上', night: '晚上' };
const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, other: 2, second: 2, third: 3 };
const N = `(\\d{1,4}|${Object.keys(COUNT).slice(0, 13).join('|')})`;

const cn = (day: string) => '日一二三四五六'[DAYS.findIndex((d) => d.startsWith(day.slice(0, 3)))];
const monthOf = (said: string) => MONTHS.indexOf(said.slice(0, 3)) + 1;
const count = (said: string | undefined) => (said === undefined ? 1 : (COUNT[said] ?? Number(said)));
const partOf = (said: string | undefined) => (said ? PARTS[said] : '');

const CLOCK = /(?:^|\s)(?:at )?(?:(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\.?|(\d{1,2}):(\d{2})|(noon|midday)|(midnight))(?=\s|$)|(?:^|\s)at (\d{1,2})(?: o.?clock)?(?=\s|$)/;
/** at 9:45、3pm：换成 9:45、15:00。带了 am、pm 的写成两位，就不会再问上午下午 */
function sayClock(m: RegExpExecArray): string | null {
  const [, h, min = '00', half, h24, m24, noon, midnight, bare] = m;
  if (noon) return '中午12点';
  if (midnight) return '晚上12点';
  if (!half) return bare ? `${bare}点` : `${h24}:${m24}`;
  if (Number(h) < 1 || Number(h) > 12) return null;
  return `${String((Number(h) % 12) + (half === 'p' ? 12 : 0)).padStart(2, '0')}:${min}`;
}

type Make = (m: string[], today: string) => string[] | string | null;
const weekdays = (said: string) => said.split(/,| and | /).filter((x) => x && x !== 'and').map((x) => cn(x)).join('、');
const LIST = `${DAY}s?(?:(?:,? and |, ?| )${DAY}s?)*`;
/** 去掉几点以后剩下的整段 */
const WHEN: [string, Make][] = [
  [`in half an hour`, () => '30分钟后'],
  [`(?:in )?an hour and a half(?: from now)?`, () => '90分钟后'],
  [`in ${N} (min|minute|hour|hr|day|week|month)s?|${N} (min|minute|hour|hr|day|week|month)s? from now`, ([, a, b, c, d]) => `${count(a ?? c)}${{ m: (b ?? d).startsWith('mon') ? '个月' : '分钟', h: '小时', d: '天', w: '周' }[(b ?? d)[0]]}后`],
  [`today`, () => '今天'],
  [`tonight`, () => '今天晚上'],
  [`this ${PART}`, ([, part]) => `今天${partOf(part)}`],
  [`(?:tomorrow|tmrw|tmr)(?: ${PART})?`, ([, part]) => `明天${partOf(part)}`],
  [`(?:the )?day after tomorrow(?: ${PART})?`, ([, part]) => `后天${partOf(part)}`],
  [`(?:(?:on |this |this coming |coming )(${DAY})|(${FULL}))(?: ${PART})?`, ([, a, b, part]) => `周${cn(a ?? b)}${partOf(part)}`],
  // 周一说 next Friday，有人指这周五，有人指下周五
  [`(?:on )?next (${DAY})(?: ${PART})?`, ([, day, part], today) => {
    const [want, from] = [cn(day), weekdayOf(today)].map((x) => (typeof x === 'string' ? '一二三四五六日'.indexOf(x) : (x + 6) % 7));
    return [...(want > from ? [`这周${cn(day)}${partOf(part)}`] : []), `下周${cn(day)}${partOf(part)}`];
  }],
  [`(?:on )?(?:the )?(?:(${MONTH}) (?:the )?${NTH}|${NTH} (?:of )?(${MONTH}))(?: (\\d{4}))?(?: in the)?(?: ${PART})?`, ([, a, b, c, d, year, part], today) => {
    const [month, day] = [monthOf(a ?? d), Number(b ?? c)];
    const [y, m, n] = today.split('-').map(Number);
    // 写了年份的，只认和不写时一样的那年
    if (year && Number(year) !== (month * 100 + day < m * 100 + n ? y + 1 : y)) return null;
    return `${month}月${day}日${partOf(part)}`;
  }],
  [`on the (\\d{1,2})(?:st|nd|rd|th)`, ([, day]) => `${day}号`],
  [`(?:on )?the last day of (?:the|this) month|(?:at )?the end of (?:the|this) month`, () => '月底'],
  [`(?:every ?day|daily|each day)|(?:every|each) ${PART}`, ([, part]) => `每天${partOf(part)}`],
  [`every (other|second|third|\\d{1,2}) days?`, ([, n]) => `每${count(n)}天`],
  [`(?:(?:every|each) (?:week|work)days?|(?:on )?weekdays|(?:on )?work days)(?: ${PART})?`, ([, part]) => `每个工作日${partOf(part)}`],
  [`(?:every|each|on) weekends?`, () => '每周六、日'],
  [`(?:(?:every|each) |every week on |weekly on )(${LIST})(?: ${PART})?`, ([, days, part]) => `每周${weekdays(days)}${partOf(part)}`],
  [`(?:on )?((?:${FULL}s)(?:(?:,? and |, ?| )${FULL}s)*)(?: ${PART})?`, ([, days, part]) => `每周${weekdays(days)}${partOf(part)}`],
  [`every (other|second|third) (${DAY})(?: ${PART})?|every (other|second|third|\\d{1,2}) weeks? on (${LIST})(?: ${PART})?`, ([, a, b, c, d, e, f]) => `每${count(a ?? d)}周的周${weekdays(b ?? e)}${partOf(c ?? f)}`],
  [`(?:on )?the last day of (?:every|each) month|(?:every month|monthly) on the last day|(?:at )?the end of (?:every|each) month`, () => '每月最后一天'],
  [`(?:on )?the ${NTH}(?: day)? of (?:every|each) month|(?:every month|monthly|each month) on the ${NTH}`, ([, a, b]) => `每月${a ?? b}号`],
  [`(?:every|each) (${MONTH}) ${NTH}|(?:every|each) ${NTH} (?:of )?(${MONTH})|(?:every year|yearly|annually) on (${MONTH}) ${NTH}|on (${MONTH}) ${NTH} (?:every|each) year`, (m) => `每年${monthOf(m[1] ?? m[4] ?? m[5] ?? m[7])}月${m[2] ?? m[3] ?? m[6] ?? m[8]}日`],
];
const RULES = WHEN.map(([source, make]) => [new RegExp(`^(?:${source})$`), make] as const);

/** 整段都是时间才认 */
export function readWhenEn(text: string, zone: string, now: number): Said | null {
  const said = text.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').replace(/^starting /, '').trim();
  const clock = CLOCK.exec(said);
  const at = clock ? sayClock(clock) : '';
  if (at === null) return null;
  const rest = (clock ? `${said.slice(0, clock.index)} ${said.slice(clock.index + clock[0].length)}` : said).replace(/\s+/g, ' ').trim().replace(/^in the (?=morning|afternoon|evening)/, 'this ');
  let days: string[] = [''];
  if (rest) {
    const made = RULES.flatMap(([re, make]) => {
      const m = re.exec(rest);
      return m ? [make(m, localOf(now, zone).date)] : [];
    })[0];
    if (!made) return null;
    days = [made].flat();
  } else if (!at) return null;
  const all = days.map((day) => {
    const zh = `${day}${at}`;
    const read = readWhen(zh, zone, now);
    return read?.length === zh.length ? read : null;
  });
  const [first] = all;
  if (!first || all.some((x) => !x)) return null;
  return { ...first, length: text.length, options: all.flatMap((x) => x!.options) };
}

const MAX_WORDS = 12;
/** 一句话里的时间和要做的事：时间在最前面、最后面，或者一头是哪天、一头是几点 */
export function splitEn(text: string, zone: string, now: number): { said: Said; text: string } | null {
  const words = text.trim().split(/\s+/);
  const ends = (from: string[]): { said: Said; time: string; text: string } | null => {
    // 从长到短找，免得 “tomorrow at 3pm” 只认出 “at 3pm”
    for (let n = Math.min(from.length, MAX_WORDS); n > 0; n--) {
      for (const [time, rest] of [[from.slice(-n), from.slice(0, -n)], [from.slice(0, n), from.slice(n)]]) {
        const said = readWhenEn(time.join(' '), zone, now);
        if (said) return { said, time: time.join(' '), text: rest.join(' ').replace(/,$/, '') };
      }
    }
    return null;
  };
  const one = ends(words);
  const two = one && ends(one.text.split(/\s+/));
  if (!one || !two) return one;
  const both = readWhenEn(`${one.time} ${two.time}`, zone, now) ?? readWhenEn(`${two.time} ${one.time}`, zone, now);
  return both && { said: both, text: two.text };
}

const ANY_MONTH = MONTH.replace('|may', '').replace('mar(?:ch)?', 'mar');
/** 要做的事里还剩着这些，就是时间没认全：宁可不设 */
const LEFT = new RegExp(
  [
    `\\b(?:${FULL}s?|${ANY_MONTH} \\d|(?:may|march) \\d|\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH}(?= |$)|(?:on|next|this|every|each|until|till|by|before|after) ${DAY}|in ${MONTH}$)\\b`,
    '\\b(?:today|tonight|tomorrow|tmrw|tmr|yesterday|morning|afternoon|evening|midnight|noon|o.?clock|every|each|until|till|before|unless|after next|later|soon|starting|within|fortnight|quarterly|biweekly|except|times|twice|weekdays?|weekends?)\\b',
    '\\b(?:for|by|until|till|before|after|around|the)$|\\b(?:this|next|last|per|a) (?:week|month|year)\\b|\\b(?:daily|weekly|monthly|yearly|annually)$|\\b(?:minutes?|hours?|days?|weeks?|months?) (?:before|from now|early|earlier|later)\\b',
    '\\bin (?:\\d|(?:a|an|half|one|two|three|four|five|six|seven|ten) (?:an |min|hour|hr|day|week|month))|\\d(?:st|nd|rd|th)\\b|\\d[:/-]\\d|\\d ?[ap]\\.?m\\b|\\b(?:at|by|around|about) \\d',
  ].join('|'),
  'i',
);
/** 还有别的意思：第二件事、条件、反话 */
const MORE = /[\n.;?!]|\b(?:not|don.?t|never|and then|if|when|also|remind me)\b/i;
export const clearEn = (what: string) => !LEFT.test(what) && !MORE.test(what);
/** 像是说了时间 */
export const hasTimeEn = (text: string) => LEFT.test(text) || CLOCK.test(text.toLowerCase());

/** 10 minutes、an hour、half an hour，返回分钟 */
export function readSpanEn(text: string): number | null {
  const said = text.trim().toLowerCase();
  if (/^(?:half an hour|half hour)$/.test(said)) return 30;
  const m = new RegExp(`^${N} (min|minute|hour|hr|day|week)s?$`).exec(said);
  return m ? count(m[1]) * { m: 1, h: 60, d: 1440, w: 10080 }[m[2][0]]! || null : null;
}

/** today、this week 说的是哪几天 */
export function rangeEn(word: string | undefined, today: string): { from?: string; to?: string } {
  const said = word?.toLowerCase() ?? '';
  const ahead = { today: 0, tonight: 0, tomorrow: 1 }[said];
  if (ahead !== undefined) return { from: addDays(today, ahead), to: addDays(today, ahead) };
  const sunday = addDays(today, (7 - weekdayOf(today)) % 7);
  return said === 'this week' ? { from: today, to: sunday } : said === 'next week' ? { from: addDays(sunday, 1), to: addDays(sunday, 7) } : {};
}
