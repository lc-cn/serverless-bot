import { addDays, localOf, weekdayOf } from './time';
import { readWhen, type Said } from './zh';

/** 英文里常见的时间说法。先逐字认出来，换成中文里同样的说法，再由 zh.ts 算：上午下午、哪一天拿不准时两边一个规矩 */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const FULL = `(?:${DAYS.join('|')})`;
/** 单独出现也只能是星期几的 */
const PLAIN = `(?:${DAYS.join('|')}|mon|tues?|wed|thu(?:rs?)?|fri)`;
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
/** at 9:45、3pm：换成 9:45、15:00。带了 am、pm 的换成 24 小时 */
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
  [PART, ([, part]) => partOf(part)],
  [`this ${PART}`, ([, part]) => `今天${partOf(part)}`],
  [`(?:tom+or+ow|tmrw|tmr)(?: ${PART})?`, ([, part]) => `明天${partOf(part)}`],
  [`(?:the )?day after tomorrow(?: ${PART})?`, ([, part]) => `后天${partOf(part)}`],
  [`(?:(?:on |this |this coming |coming )(${DAY})|(${PLAIN}))(?: ${PART})?`, ([, a, b, part]) => `周${cn(a ?? b)}${partOf(part)}`],
  // 周一说 next Friday，有人指这周五，有人指下周五
  [`(?:on )?next (${DAY})(?: ${PART})?`, ([, day, part], today) => {
    const [want, from] = [cn(day), weekdayOf(today)].map((x) => (typeof x === 'string' ? '一二三四五六日'.indexOf(x) : (x + 6) % 7));
    return [...(want > from ? [`这周${cn(day)}${partOf(part)}`] : []), `下周${cn(day)}${partOf(part)}`];
  }],
  [`(?:on )?(?:the )?(?:(${MONTH}) (?:the )?${NTH}|${NTH} (?:of )?(${MONTH}))(?: (\\d{4}))?(?: in the)?(?: ${PART})?`, ([, a, b, c, d, year, part]) => {
    const [month, day] = [monthOf(a ?? d), Number(b ?? c)];
    return `${year ? `${year}年` : ''}${month}月${day}日${partOf(part)}`;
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
  const said = text.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const clock = CLOCK.exec(said);
  const at = clock ? sayClock(clock) : '';
  if (at === null) return null;
  const rest = (clock ? `${said.slice(0, clock.index)} ${said.slice(clock.index + clock[0].length)}` : said).replace(/\s+/g, ' ').trim();
  // 单独一个 morning 不算说了时间，at 7 in the morning 才算
  if (/^(?:morning|afternoon|evening|night)$/.test(rest) || (!clock && rest === 'at night')) return null;
  const whole = rest.replace(/(^| )(?:in the|at) (?=morning|afternoon|evening|night)/, '$1');
  let days: string[] = [''];
  if (rest) {
    const made = RULES.flatMap(([re, make]) => {
      const m = re.exec(whole);
      return m ? [make(m, localOf(now, zone).date)] : [];
    })[0];
    if (!made) return null;
    days = [made].flat();
  } else if (!at) return null;
  const all = days.map((day) => {
    const zh = `${day}${at}`;
    const read = readWhen(zh, zone, now, Boolean(clock?.[3]));
    return read?.length === zh.length ? read : null;
  });
  const [first] = all;
  if (!first || all.some((x) => !x)) return null;
  return { ...first, length: text.length, options: all.flatMap((x) => x!.options) };
}

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const MINUTES: Record<string, string> = { fifteen: '15', thirty: '30', 'forty five': '45', 'forty-five': '45' };
const HOURS = new RegExp(`\\bat (${NUMBERS.join('|')})(?: (fifteen|thirty|forty.five))?(?=$|[,.]| (?:[ap]\\.?m|o.?clock|today|tonight|tom+or+ow|in the|at night|on|every|to|${PLAIN})\\b)`, 'gi');
/** at seven、at 7 30、alarm for 7 写成 at 7、at 7:30；说了睡觉、起床的补上早晚 */
export function plainTimes(text: string, /** 一上来的数字就是几点 */ alarm = false): string {
  const bed = /\b(?:go(?:ing)? to (?:bed|sleep)|bedtime|sleep)\b/i.test(text);
  const up = /\b(?:wake|get up|breakfast)\b/i.test(text);
  let said = text;
  if (alarm) said = said.replace(new RegExp(`^(?=(?:\\d{1,2}|${NUMBERS.join('|')})\\b)(?!\\w+ (?:min|hour|hr|day|week|month))`, 'i'), 'at ');
  said = said.replace(HOURS, (_, h: string, m?: string) => `at ${NUMBERS.indexOf(h.toLowerCase()) + 1}${m ? `:${MINUTES[m.toLowerCase()] ?? '45'}` : ''}`);
  said = said.replace(/\bat (\d{1,2}) ([0-5]\d)\b/gi, 'at $1:$2');
  if (!(bed || up) || /\b(?:morning|noon|afternoon|evening|night|tonight)\b/i.test(said)) return said;
  return said.replace(/\bat (\d{1,2})(:\d{2})?(?! ?[ap]\.?m|\d|:)/gi, (all, h: string, m = '') => {
    const hour = Number(h);
    if (up) return hour >= 4 && hour <= 11 ? `at ${h}${m}am` : all;
    if (hour === 12) return m ? `at 12${m}am` : 'at midnight';
    return hour >= 1 && hour <= 3 ? `at ${h}${m}am` : hour >= 8 && hour <= 11 ? `at ${h}${m}pm` : all;
  });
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

const UNIT = '(?:min|minute|hour|hr|day|week|month|year)s?';
const ORDINAL = '(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|thirtieth|twenty.\\w+|thirty.first)';
const FEW = '(?:a|an|half|one|two|three|four|five|six|seven|eight|nine|ten|few|couple|several|\\d+)';
/** 要做的事里还剩着这些，就是时间没认全：宁可不设 */
const LEFT = new RegExp(
  [
    // 星期、月份、几号
    `\\b(?:${DAYS.join('|')})s?\\b|\\b(?:mon|tues?|wed|thu(?:rs?)?|fri)\\b|(?<!\\bthe )\\b(?:sat|sun)$|\\b(?:on|next|this|every|each|until|till|by|before|after|and) ${DAY}\\b`,
    `\\b${MONTH} (?:the )?\\d|\\b\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH}(?![a-z])|\\b(?:in|early|mid|late|since|until|till|by|before|after|next|this|every|each) (?:early |mid |late )?${MONTH}(?![a-z])`,
    `\\b(?:on|of) the ${ORDINAL}(?= of|$)|\\b(?:on|${MONTH}) (?:the )?${ORDINAL}$|\\bon ${ORDINAL}\\b|\\bthe ${ORDINAL}(?: \\w+)? of\\b|\\b\\d+(?:st|nd|rd|th)\\b`,
    "\\b(?:on|at|by|before|this|next) (?:[\\w'’]+ ){0,2}(?:day|birthday|anniversary|christmas|xmas|easter|thanksgiving|halloween|valentine.?s?|new year.?s?|summer|winter|spring|fall|autumn|eve)\\b|\\b(?:black|good|cyber|easter)$",
    `\\b(?:end|middle|start|beginning|half) of (?:the )?(?:week|month|year|${MONTH})|\\bmid.?${MONTH}|\\b(?:february|march|july|september|october|november|december)$`,
    // 错拼的和别的写法
    '\\b(?!holiday|payday)\\w{2,5}[srni]day\\b|\\b(?:to|2)m+or+\\w*|\\bm-f\\b|\\ball (?:day|week|month|year)\\b|\\balternate\\b|\\bat night\\b|^(?:and|early|late|thirty|fifteen|forty|twenty|ten|fifty)\\b',
    // 哪一段、多久一次
    '\\b(?:today|tonight|tom+or+ow|tmrw|tmr|yesterday|mornings?|afternoons?|evenings?|midnight|noon|midday|nightly|weeknights?|nights$|o.?clock|every|each|until|till|before|unless|except|times|twice|once a|weekdays?|weekends?|after next|later|soon|starting|within|fortnight|quarterly|biweekly)\\b',
    `\\b(?:this|next|last|per|a) (?:day|week|month|year|night)\\b|\\b(?:daily|weekly|monthly|yearly|annually)$|\\b${UNIT} (?:before|from now|early|earlier|later)\\b`,
    `\\bin (?:a )?${FEW} (?:of )?${UNIT}\\b|\\bfor (?:the next )?(?:a )?${FEW} (?:of )?(?:day|week|month|year)s?\\b|\\b(?:half|quarter) (?:past|to|after)\\b`,
    // 数字的时间，和后面本来跟着时间的词
    '\\d[:/-]\\d|\\d ?[ap]\\.?m\\b|\\d+ ?x\\b|\\b(?:at|by|in|around|about|from) \\d|^(?:at|by)\\b|^(?:for|on)\\b(?! (?:the|my|our|a|his|her) )|^[\\d\\s]+$',
    '\\b(?:for|by|from|to|until|till|before|after|around|the|and|or|is|are|was|starts?|begins?)$',
  ].join('|'),
  'i',
);
/** 还有别的意思：第二件事、条件、反话 */
const MORE = /[\n.;?!]|\b(?:not|don.?t|never|and then|if|when|also|remind me)\b|^(?:what|how|why|where|who|whether)\b/i;
export const clearEn = (what: string) => !LEFT.test(what) && !MORE.test(what);
/** 像是说了时间 */
export const hasTimeEn = (text: string) => LEFT.test(text) || CLOCK.test(text.toLowerCase());

/** ten to seven、five twenty、ten past six：这样报时的不认 */
const SPOKEN = new RegExp(`\\b(?:${NUMBERS.join('|')}|twenty|\\d{1,2}) (?:to|past) (?:${NUMBERS.join('|')}|\\d{1,2})\\b|\\bat (?:${NUMBERS.join('|')}) (?:oh |o )?(?:${NUMBERS.join('|')}|twenty|forty|fifty)\\b`, 'i');
export const isSpoken = (text: string) => SPOKEN.test(text);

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
