import type { When } from './timing';
import { addDays, localOf, makeTime, weekdayOf } from './time';

/** 英文里最常见的几种说法。别的交给 AI */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY = `(?:${DAYS.join('|')})`;
const TIME = '(?:at )?(\\d{1,2})(?::(\\d{2}))? ?([ap])\\.?m\\.?|at (\\d{1,2}):(\\d{2})|at (noon)';
const WHEN: [RegExp, (m: RegExpExecArray, today: string) => When | null][] = [
  [new RegExp(`^in (\\d{1,4}|an?|half an) (minute|hour|day)s?$`), ([, n, unit], today) => {
    const count = n === 'half an' ? 0.5 : /^a/.test(n) ? 1 : Number(n);
    if (unit === 'day') return Number.isInteger(count) ? { date: addDays(today, count) } : null;
    return n === 'half an' && unit === 'minute' ? null : { inMinutes: count * (unit === 'hour' ? 60 : 1) };
  }],
  [/^today$/, (_, today) => ({ date: today })],
  [/^tonight$/, (_, today) => ({ date: today, time: '20:00' })],
  [/^tomorrow$/, (_, today) => ({ date: addDays(today, 1) })],
  [/^tomorrow (morning|afternoon|evening|night)$/, ([, part], today) => ({ date: addDays(today, 1), time: { morning: '09:00', afternoon: '15:00', evening: '19:00', night: '20:00' }[part] })],
  [new RegExp(`^on (${DAY})$`), ([, day], today) => {
    const ahead = (DAYS.indexOf(day) - weekdayOf(today) + 7) % 7;
    return ahead ? { date: addDays(today, ahead) } : null;
  }],
  [/^every day$/, () => ({ repeat: { unit: 'day' } })],
  [/^every weekday$/, () => ({ repeat: { unit: 'week', weekdays: [1, 2, 3, 4, 5] } })],
  [new RegExp(`^every (${DAY})$`), ([, day]) => ({ repeat: { unit: 'week', weekdays: [DAYS.indexOf(day)] } })],
  [/^(?:every month on the|on the) (\d{1,2})(?:st|nd|rd|th)(?: of every month| of each month)?$/, ([said, day]) => (!/every|each/.test(said) ? null : { repeat: { unit: 'month', monthDay: Number(day) } })],
];

/** 整段都是时间才认 */
export function readWhenEn(text: string, zone: string, now: number): When | null {
  const said = text.trim().toLowerCase();
  const today = localOf(now, zone).date;
  const clock = new RegExp(`(?:^|\\s)(?:${TIME})(?=\\s|$)`).exec(said);
  let time: string | undefined;
  if (clock) {
    const [, h, m, half, h24, m24, noon] = clock;
    const hour = noon ? 12 : h24 ? Number(h24) : (Number(h) % 12) + (half === 'p' ? 12 : 0);
    const minute = Number(m ?? m24 ?? 0);
    // at 3:00 说不清上午下午
    if ((h && (Number(h) < 1 || Number(h) > 12)) || hour > 23 || minute > 59 || (h24 && hour >= 1 && hour <= 12 && h24.length < 2)) return null;
    time = makeTime(hour, minute);
  }
  const rest = (clock ? `${said.slice(0, clock.index)} ${said.slice(clock.index + clock[0].length)}` : said).replace(/\s+/g, ' ').trim();
  if (!rest) return time ? { time } : null;
  for (const [re, make] of WHEN) {
    const m = re.exec(rest);
    const when = m && make(m, today);
    if (m) return !when || (time && when.inMinutes) ? null : { ...when, ...(time ? { time } : {}) };
  }
  return null;
}

/** 一句话里的时间和要做的事：时间在最前面或最后面 */
export function splitEn(text: string, zone: string, now: number): { when: When; text: string } | null {
  const words = text.trim().split(/\s+/);
  // 从长到短找，免得 “tomorrow at 3pm” 只认出 “at 3pm”
  for (let n = Math.min(words.length, 9); n > 0; n--) {
    const tail = readWhenEn(words.slice(-n).join(' '), zone, now);
    if (tail) return { when: tail, text: words.slice(0, -n).join(' ') };
    const head = readWhenEn(words.slice(0, n).join(' '), zone, now);
    if (head) return { when: head, text: words.slice(n).join(' ') };
  }
  return null;
}
