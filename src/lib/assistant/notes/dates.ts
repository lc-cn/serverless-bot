/**
 * 认出通知里的日期。用来核对 AI 说的是哪天：两边对不上就问他，不猜。
 * 日期一律是 YYYY-MM-DD，按 base 那天推算。
 */

export type Found = {
  /** 原文里的那几个字 */
  text: string;
  from: number;
  to: number;
  /** 哪几天都说得通，按可能性排。空的是看得出写了日期、但算不出来 */
  days: string[];
  /** 靠“明天”“周三”这样的话推算出来的，不是写明的几月几日 */
  relative: boolean;
  /** 和前一个连成一段，例如“10日至15日”里的 15 日 */
  ends?: boolean;
  /** 和前一个连着写的，一段时间或并列的几天 */
  joined?: boolean;
};

const DAY_MS = 86_400_000;
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number): string => new Date(ms(day) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((ms(to) - ms(from)) / DAY_MS);
/** 1 是周一，7 是周日 */
export const weekdayOf = (day: string): number => new Date(ms(day)).getUTCDay() || 7;

export function isDay(text: string): boolean {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? ms(text) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text;
}

/** 编号和全角先换掉：“①1月6日”不能变成“11月6日” */
export const plain = (text: string): string =>
  text
    .replace(/[\u2460-\u24ff\u2776-\u2793\u3220-\u3229\u3280-\u3289]|\d\ufe0f?\u20e3/g, ' • ')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    // 很长的空白会让后面的正则算很久
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n');

const DIGITS = '零一二三四五六七八九';
/** 十五、廿三、15 */
export function toNumber(text: string): number {
  text = text.replace(/^[零〇](?=.)/, '');
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '两' || text === '兩') return 2;
  if (text === '元' || text === '正') return 1;
  const [, tens, ones] = /^([一二三四五]?十|廿)?([一二三四五六七八九])?$/.exec(text) ?? [];
  const ten = tens === undefined ? 0 : tens === '廿' ? 2 : tens === '十' ? 1 : DIGITS.indexOf(tens[0]);
  return ten * 10 + (ones ? DIGITS.indexOf(ones) : 0);
}

const NUM = '(?:\\d{1,2}|[一二三]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|[一二三四五六七八九])';
const WEEK = '(?:周|週|星期|礼拜|禮拜)';
const WEEKDAY = `${WEEK}([一二三四五六日天末])`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_EN = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAYS_EN = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_EN = '(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
/** 连成一段或并列的几天之间 */
const JOIN = /^\s*(?:(?:\(|,|,\s*)?(?:周|週|星期|礼拜|禮拜)[一二三四五六日天]\)?)?\s*(?:[-–—~～至到、和及]|to\b|through\b|and\b|&)+\s*$/i;
const RANGE = /[-–—~～至到]|to\b|through\b/i;

/** 写明了月和日，没写年：离 base 最近的那一年，过去的只认最近两个月 */
function nearest(base: string, month: number, day: number): string[] {
  const text = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const year = Number(base.slice(0, 4));
  return [year - 1, year, year + 1].map((y) => `${y}-${text}`).filter((d) => isDay(d) && daysBetween(base, d) >= -60 && daysBetween(base, d) < 305).slice(0, 1);
}

const monthStart = (day: string, add = 0): string => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + add, 1)).toISOString().slice(0, 10);
};
const monthEnd = (day: string, add = 0) => addDays(monthStart(day, add + 1), -1);
const inMonth = (start: string, day: number) => [`${start.slice(0, 8)}${String(day).padStart(2, '0')}`].filter(isDay);

/** 只说了周几。prefix：这、下、下下、上 */
function byWeekday(base: string, prefix: string, weekday: number): string[] {
  const today = weekdayOf(base);
  const same = addDays(base, weekday - today);
  const next = addDays(same, 7);
  if (/^上/.test(prefix)) return [addDays(same, -7)];
  if (/^下下/.test(prefix)) return [addDays(same, 14)];
  // 这周的那天还没到时，有人说“下周五”指的是这个周五
  if (/^下|next/.test(prefix)) return weekday > today ? [next, same] : [next];
  if (weekday > today) return [same];
  if (weekday === today) return [base, next];
  // “这周五”已经过了：周日说的多半是下一个
  return /^[这這本]|this/.test(prefix) ? (today === 7 ? [next, same] : [same]) : [next];
}

type Rule = { re: RegExp; read(m: RegExpExecArray, base: string, previous: Found | undefined, english: boolean): Pick<Found, 'days' | 'relative'> | null };
const sure = (days: string[]) => ({ days, relative: false });
const from = (days: string[]) => ({ days, relative: true });
const rule = (source: string, read: Rule['read'], flags = ''): Rule => ({ re: new RegExp(source, `y${flags}`), read });

const WEEK_WORD: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const SOON: Record<string, number> = { 今: 0, 明: 1, 后: 2, 後: 2, 昨: -1, 前: -2 };
const wordStart = '(?<![a-z])';

// “1月10日至15日”“12日、13日”：月份跟着前面那个
const DAY_ONLY = rule(`(?<![\\d.:月])(\\d{1,2}|[二三]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|[一二三四五六七八九])\\s*(?:日|号(?![楼樓线線门門馆館厅廳桌院店机機码碼群教公宿车車床柜库庫]|[a-z\\d])|號(?![樓線門館廳桌院店機碼群教公宿車床櫃庫]|[a-z\\d]))(?!(?:以|之)?[内內后後间用常志报報程期])`, ([, d], base, previous) => {
  const day = toNumber(d);
  if (day < 1 || day > 31) return null;
  if (previous?.ends !== undefined && previous.days.length === 1) {
    const start = monthStart(previous.days[0]);
    const here = inMonth(start, day);
    return { days: here.length && here[0] >= previous.days[0] ? here : inMonth(monthStart(start, 1), day), relative: previous.relative };
  }
  const here = inMonth(monthStart(base), day);
  const next = inMonth(monthStart(base, 1), day);
  const late = inMonth(monthStart(base, 2), day);
  // 昨天刚过的那个日子，也可能说的就是它
  return from(here.length && here[0] >= base ? here : here.length && daysBetween(here[0], base) <= 5 ? [...next, ...here] : next.length ? next : late);
});

/** 从上往下试，先写的先认 */
const RULES: Rule[] = [
  rule('(20\\d{2})\\s*(?:年\\s*|[-/.])(\\d{1,2}|[一二三四五六七八九十]{1,2}|元|正)\\s*(?:月\\s*|[-/.])(\\d{1,2}|[一二三四五六七八九十廿]{1,3})(?!\\d)\\s*[日号號]?', ([, y, m, d]) => {
    const day = `${y}-${String(toNumber(m)).padStart(2, '0')}-${String(toNumber(d)).padStart(2, '0')}`;
    return isDay(day) ? sure([day]) : sure([]);
  }),
  // 农历、节日和“过两天”算不出来，要问他
  rule('过(?:两|几|些)天|改天', () => sure([])),
  rule('(?:农历|農曆|阴历|腊月|臘月|正月|冬月)(?:[一二三四五六七八九十腊臘正冬]{1,2}月)?(?:初?[一二三四五六七八九十廿]{1,3}|\\d{1,2})?[日号]?|除夕|元宵节?|大年(?:初[一二三四五六七八]|三十)|(?:春节|五一|国庆|國慶|中秋|端午|清明|元旦|寒假|暑假|放假|开学|節|节|期末|年)(?:假期|长假)?(?:之?前|以前)', () => sure([])),
  rule('(?<![\\d一二三四五六七八九十两兩几半今明去每章])(?:春节|五一|国庆|國慶|中秋|端午|清明|元旦|寒假|暑假|放假|开学|節|节|年)(?:假期|长假)?(?:之?[后後]|以[后後])', () => sure([])),
  rule('(\\d{1,2}|十[一二]?|[一二三四五六七八九])\\s*月\\s*(?:底|末)', ([, m], base) => {
    const [first] = nearest(monthStart(base), toNumber(m), 1);
    return sure(first ? [monthEnd(first)] : []);
  }),
  rule('(今年|明年|后年)\\s*(\\d{1,2}|十[一二]?|[一二三四五六七八九元])\\s*月\\s*(\\d{1,2}|[二三]?十[一二三四五六七八九]?|[一二三四五六七八九])\\s*[日号號]', ([, which, m, d], base) => {
    const year = Number(base.slice(0, 4)) + ['今年', '明年', '后年'].indexOf(which);
    return sure([`${year}-${String(toNumber(m)).padStart(2, '0')}-${String(toNumber(d)).padStart(2, '0')}`].filter(isDay));
  }),
  rule(`(?:(下个?月|本月|这个?月|當月|当月))\\s*(${NUM})\\s*[日号號]`, ([, which, d], base) => sure(inMonth(monthStart(base, /^下/.test(which) ? 1 : 0), toNumber(d)))),
  rule(`(?<!\\d)(\\d{1,2}|十[一二]?|[一二三四五六七八九元])\\s*月\\s*(?:份\\s*)?(\\d{1,2}|[二三]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|[一二三四五六七八九])(?!\\d|个|個|月)\\s*[日号號]?`, ([all, m, d], base) =>
    // “八月十五晚上”这样写的多半是农历
    /[日号號]$/.test(all.trim()) || /\d/.test(d) ? sure(nearest(base, toNumber(m), toNumber(d))) : sure([]),
  ),
  rule(`(下个?月|本月|这个?月|当月)?(?:月底|月末|底)(?![下层層部])`, ([all, which], base) => (all === '底' ? null : from([monthEnd(base, which?.startsWith('下') ? 1 : 0)]))),
  // 21/04/2027；05/06/2027 各国读法不一样，两种都算
  rule('(?<![\\d/])(\\d{1,2})/(\\d{1,2})/(20\\d{2})(?!\\d)', ([, a, b, y]) =>
    sure([...new Set([[a, b], [b, a]].map(([m, d]) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`))].filter(isDay)),
  ),
  rule('(\\d{1,2})\\s*/\\s*(\\d{1,2})(?![\\d/])', ([, a, b], base, _previous, english) => {
    // 英文里 13/1 只能是 1 月 13 日；5/1 是 5 月 1 日还是 1 月 5 日，各国不一样
    const days = nearest(base, Number(a), Number(b));
    if (english && days.length && a !== b) return sure([...days, ...nearest(base, Number(b), Number(a))]);
    return sure(days.length || Number(a) <= 12 ? days : nearest(base, Number(b), Number(a)));
  }),
  rule('(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})(?![\\d.]|\\s*(?:元|块|万|折|分|小时|米|%|公里|k|倍|版|斤|升|寸|G|M|度|月))', ([, a, b], base) => {
    const days = nearest(base, Number(a), Number(b));
    return days.length ? sure(days) : null;
  }),
  DAY_ONLY,
  rule(`(?<![每毎])(上|下下|下|这|這|本)个?${WEEK}的?\\s*${WEEKDAY}`, ([, prefix, d], base) => (d === '末' ? null : from(byWeekday(base, prefix, WEEK_WORD[d])))),
  rule(`(?<![每毎])(上上?个?|下下个?|下个?|这个?|這個?|本)?${WEEKDAY}`, ([, prefix = '', d], base) => {
    if (d === '末') return from([...byWeekday(base, prefix, 6), ...byWeekday(base, prefix, 7)]);
    return from(byWeekday(base, prefix, WEEK_WORD[d]));
  }),
  rule('(?<![然以之最])(?:([今明昨])(?:天|日|早|晚|晨|儿)|([后後])(?:天|日|儿))|大[后後]天|前天', ([all, near, later], base) => from([addDays(base, all.startsWith('大') ? 3 : all === '前天' ? -2 : (SOON[near ?? later] ?? 0))])),
  // “收到后 7 日内”“会议结束后三天内”：不知道从哪天算
  rule(`(?<=[后後]\\s*)(?:${NUM}|两|兩)\\s*(?:个|個)?\\s*(?:天|日|周|週|星期|工作日|自然日)\\s*(?:之|以)?(?:内|內)`, () => sure([])),
  rule(`(${NUM}|两|兩)\\s*(?:个|個)?\\s*(天|日|周|週|星期|礼拜|工作日|自然日)\\s*(?:之|以)?(?:内|內)`, ([, n, unit], base) => from(unit === '工作日' ? [] : [addDays(base, toNumber(n) * (/[天日]/.test(unit) ? 1 : 7))])),
  rule(`(${NUM}|两|兩)\\s*(天|日|周|週|个星期|個星期)\\s*(?:之|以)?(?:后|後)`, ([, n, unit], base) => from([addDays(base, toNumber(n) * (/[天日]/.test(unit) ? 1 : 7))])),
  rule('(\\d{1,3})\\s*(?:个|個)?小时(?:之|以)?内', ([, n], base) => from([addDays(base, Math.ceil(Number(n) / 24))])),
  rule(`${wordStart}${MONTH_EN}\\s*(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?!\\d|:)(?:,?\\s*(20\\d{2})(?!\\d|\\s*(?:h|:)))?`, ([, m, d, y], base) => english(base, m, d, y), 'i'),
  // “Oct 25–29”“25–29 October”：另一头的月份跟着走
  rule(`(?<=${wordStart}${MONTH_EN}\\s*\\d{1,2}(?:st|nd|rd|th)?\\s*(?:[-–—~]|to|through|and|&)\\s*)(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:]|\\.\\d|\\s*(?:[ap]\\.?m|o'clock))`, (m, _base, previous) => {
    if (previous?.ends === undefined || previous.days.length !== 1) return null;
    const days = inMonth(monthStart(previous.days[0]), Number(m.at(-1)));
    return days.length && days[0] > previous.days[0] ? sure(days) : null;
  }, 'i'),
  rule(`(?<![\\d:.])(\\d{1,2})(?:st|nd|rd|th)?(?=\\s*(?:[-–—~]|to|through|and|&)\\s*\\d{1,2}(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_EN}(?![a-z]))`, ([, d, m], base) => english(base, m, d), 'i'),
  // “Saturday the 18th”“by the 22nd”
  rule(`${wordStart}(?:${DAY_EN},?\\s+(?:the\\s+)?|the\\s+)(\\d{1,2})(?:st|nd|rd|th)(?![a-z]|\\s+(?:of\\s+)?${MONTH_EN}|\\s+(?:floor|time|grade|anniversary|place|year|week|edition|annual|century|street|avenue))`, ([, w, d], base) => {
    // 昨天刚过的那个日子，也可能说的就是它
    const days = [0, 1, 2].flatMap((n) => inMonth(monthStart(base, n), Number(d))).filter((x) => daysBetween(base, x) >= -5);
    if (!days.length) return null;
    const [near] = days[0] < base ? days.slice(1) : days;
    if (!w) return sure(days[0] < base ? [near, days[0]].filter(Boolean) : [near]);
    const wanted = DAYS_EN.indexOf(w.slice(0, 3).toLowerCase()) + 1;
    const right = days.slice(0, 2).find((x) => weekdayOf(x) === wanted);
    // 周几和几号对不上，两种都说得通
    return sure(right ? [right] : [days[0], ...[1, 2, 3, -1, -2, -3].map((n) => addDays(days[0], n)).filter((x) => weekdayOf(x) === wanted)]);
  }, 'i'),
  rule(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_EN}(?![a-z])(?:,?\\s*(20\\d{2})(?!\\d|\\s*(?:h|:)))?`, ([, d, m, y], base) => english(base, m, d, y), 'i'),
  rule(`${wordStart}(?:(this|next|coming|last)\\s+)?${DAY_EN}(?![a-z])`, ([, prefix = '', d], base) => from(byWeekday(base, prefix.toLowerCase() === 'last' ? '上' : prefix.toLowerCase(), DAYS_EN.indexOf(d.slice(0, 3).toLowerCase()) + 1)), 'i'),
  rule(`${wordStart}(the day after tomorrow|tomorrow|today|tonight|yesterday|end of (?:the |this )?month)(?![a-z])`, ([, w], base) => {
    const word = w.toLowerCase();
    return from([word.startsWith('end') ? monthEnd(base) : addDays(base, word.startsWith('the day') ? 2 : word === 'tomorrow' ? 1 : word === 'yesterday' ? -1 : 0)]);
  }, 'i'),
];

function english(base: string, month: string, day: string, year?: string) {
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  if (!year) return sure(nearest(base, m, Number(day)));
  return sure([`${year}-${String(m).padStart(2, '0')}-${day.padStart(2, '0')}`].filter(isDay));
}

/** 后面括号里的周几，或前面的“Friday,” */
const WITH_WEEKDAY = new RegExp(`^\\s*[(,,|]?\\s*(?:${WEEK}([一二三四五六日天])|${DAY_EN}(?![a-z]))\\s*\\)?`, 'i');
/** “10-15日”“1月10-15日”里前一个数字 */
const SHORT_RANGE = /(?<![\d./:-])(\d{1,2})\s*[-–—~～至到]\s*(?=\d{1,2}\s*[日号號](?![内內]))/y;

/** 按先后列出全部日期。text 要先过 plain()。english：整段是英文，5/1 有两种读法 */
export function datesIn(text: string, base: string, english = false): Found[] {
  const found: Found[] = [];
  let i = 0;
  while (i < text.length) {
    const last = found.at(-1);
    const between = last && text.slice(last.to, i);
    const joined = between !== undefined && between.length <= 12 && JOIN.test(between);
    let hit: { end: number; days: string[]; relative: boolean } | null = null;
    SHORT_RANGE.lastIndex = i;
    const short = SHORT_RANGE.exec(text);
    if (short && !joined) {
      const end = new RegExp(`\\d{1,2}`, 'y');
      end.lastIndex = i + short[0].length;
      // “10-15日”的 10 日先当成一天，后面的 15 日再接上
      if (Number(end.exec(text)?.[0]) > Number(short[1])) {
        const read = DAY_ONLY.read(Object.assign([short[1], short[1]], { index: i, input: text }) as unknown as RegExpExecArray, base, undefined, english);
        if (read) hit = { end: i + short[1].length, ...read };
      }
    }
    for (const { re, read } of hit ? [] : RULES) {
      re.lastIndex = i;
      const m = re.exec(text);
      const result = m && m[0] ? read(m, base, joined ? { ...last!, ends: true } : undefined, english) : null;
      if (result) {
        hit = { end: i + m![0].trimEnd().length, ...result };
        break;
      }
    }
    if (!hit) {
      i++;
      continue;
    }
    let { end } = hit;
    let { days } = hit;
    // “1月6日(周四)”：对不上时两种都说得通，要问
    const week = WITH_WEEKDAY.exec(text.slice(end));
    const isWeekday = new RegExp(`^(?:${WEEKDAY}|.{0,2}${WEEKDAY}$|${DAY_EN}$)`, 'i').test(text.slice(i, end));
    if (week && !isWeekday && days.length && !/^\s*[,,]?\s*(?:周|週|星期|礼拜|禮拜)[一二三四五六日天]\s*[至到~-]/.test(text.slice(end))) {
      const wanted = week[1] ? WEEK_WORD[week[1]] : DAYS_EN.indexOf(week[2].slice(0, 3).toLowerCase()) + 1;
      const right = days.filter((d) => weekdayOf(d) === wanted);
      days = right.length ? right : [days[0], ...[1, 2, 3, -1, -2, -3].map((n) => addDays(days[0], n)).filter((d) => weekdayOf(d) === wanted)];
      end += week[0].length;
    }
    // “Friday, 15 January”：前面那个周几说的是同一天
    if (last && !hit.relative && days.length && /^\s*,?\s*$/.test(text.slice(last.to, i)) && new RegExp(`^${DAY_EN}$`, 'i').test(last.text)) {
      const wanted = DAYS_EN.indexOf(last.text.slice(0, 3).toLowerCase()) + 1;
      // “Thursday–Friday, Nov 18–19”：第一天对的是前面那个周几
      const first = last.joined ? found.at(-2) : undefined;
      if (first && new RegExp(`^${DAY_EN}$`, 'i').test(first.text) && weekdayOf(days[0]) === DAYS_EN.indexOf(first.text.slice(0, 3).toLowerCase()) + 1) found.splice(-2, 1);
      else if (weekdayOf(days[0]) !== wanted) days = [days[0], ...[1, 2, 3, -1, -2, -3].map((n) => addDays(days[0], n)).filter((d) => weekdayOf(d) === wanted)];
      found.pop();
      found.push({ text: text.slice(last.from, end), from: last.from, to: end, days, relative: false });
      i = end;
      continue;
    }
    // “1月6日前一天”
    const before = /^\s*(?:的|之)?(?:前([一二两三1-9])(?:天|日)|(前)[一1]?晚)/.exec(text.slice(end));
    if (before && days.length) {
      days = days.map((d) => addDays(d, -(before[2] ? 1 : toNumber(before[1]))));
      end += before[0].length;
    }
    const ends = joined && RANGE.test(between!);
    found.push({ text: text.slice(i, end), from: i, to: end, days, relative: hit.relative, ...(ends ? { ends } : {}), ...(joined ? { joined } : {}) });
    i = end;
  }
  return found;
}

/** 写明的时间，HH:mm。sure：看得出是上午还是下午；没说的只知道是几点 */
export function timesIn(text: string): { time: string; sure: boolean }[] {
  const out: { time: string; sure: boolean }[] = [];
  const hourWord = '(\\d{1,2}|二?十[一二三四五六七八九]?|[零一二两三四五六七八九])';
  const re = new RegExp(`(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|晚间|夜里|半夜|深夜|今晚|明晚|今早|明早|当晚|早|晚)?\\s?${hourWord}\\s?(?:[::]\\s?([0-5]\\d)(?!\\d)|[点點時时](?!间|候)\\s?(半|[一三13]刻|[零〇]?[0-5]?\\d(?=\\s?分)|[0-5]\\d(?!\\d)|[零〇]?[一二三四五六七八九](?=分)|[一二三四五]?十[一二三四五六七八九]?)?\\s?分?|(?=\\s?[ap]\\.?m))\\s?([ap]\\.?m)?`, 'gi');
  for (const [, part = '', h, colon, tail, half = ''] of text.matchAll(re)) {
    let hour = toNumber(h);
    if (hour > 24) continue;
    const minute = colon ?? (tail === '半' ? '30' : /^[一1]刻/.test(tail ?? '') ? '15' : /^[三3]刻/.test(tail ?? '') ? '45' : String(toNumber(tail ?? '0')).padStart(2, '0'));
    const pm = /^p/i.test(half);
    const am = /^a/i.test(half);
    const night = /晚|夜/.test(part);
    let sure = hour > 12 || hour === 0 || pm || am || part !== '' || (colon !== undefined && h.length === 2);
    if (pm || /下午|傍晚/.test(part)) hour = hour < 12 ? hour + 12 : hour;
    else if (am || /凌晨/.test(part)) hour = hour === 12 ? 0 : hour;
    else if (part === '中午') hour = hour <= 3 ? hour + 12 : hour;
    else if (night) {
      if (hour === 12) hour = 24;
      else if (hour >= 5 && hour < 12) hour += 12;
      // “夜里 2 点”“今晚 1 点”是过了零点，哪天说不准
      else if (hour < 5) sure = false;
    }
    // 24 点算在当天里
    out.push({ time: hour === 24 ? '23:59' : `${String(hour).padStart(2, '0')}:${minute}`, sure });
  }
  return out;
}
