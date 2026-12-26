/** 从一句话里认出说的是哪一天。只认说得清楚的，认不出来就不管 */

type Day = { y: number; m: number; d: number };
const DAY_MS = 24 * 60 * 60 * 1000;
const at = ({ y, m, d }: Day) => Date.UTC(y, m - 1, d);
const dayOf = (time: number): Day => {
  const x = new Date(time);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
};
const isReal = (day: Day) => day.m >= 1 && day.m <= 12 && dayOf(at(day)).d === day.d;

/** 那个时区的今天 */
export function todayIn(timeZone: string, now = new Date()): Day {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  return { y, m, d };
}

const WEEK = '日一二三四五六';
const NUMBER = String.raw`\d{1,2}|[一二三四五六七八九十]{1,3}`;
const numberOf = (text: string): number => {
  if (/^\d+$/.test(text)) return Number(text);
  const [tens, ones] = text.includes('十') ? text.split('十') : ['0', text];
  const digit = (x: string, none: number) => (x === '0' ? 0 : x ? '一二三四五六七八九'.indexOf(x) + 1 : none);
  return digit(tens, 1) * 10 + digit(ones, 0);
};

/** 过去半年以内的算说错了；更早的多半是说明年 */
const PAST_DAYS = 180;

export function readDay(text: string, today: Day): { day: Day; past: boolean; /** 写成了“后天”“周六”，要换成日期主人才看得懂 */ relative: boolean } | null {
  const now = at(today);
  const near = [...text.matchAll(/大后天|后天|明天|明晚|明早|今天|今晚|今早/g)];
  const weekdays = [...text.matchAll(/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/g)];
  const dates = [...text.matchAll(new RegExp(String.raw`(?<![\d.])(${NUMBER})\s*月\s*(${NUMBER})\s*[日号]?`, 'g'))];
  const full = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(text);
  if (full) {
    const day = { y: Number(full[1]), m: Number(full[2]), d: Number(full[3]) };
    return isReal(day) ? { day, past: at(day) < now, relative: false } : null;
  }
  // “周六或者周日”“12 月 1 号到 3 号”说了不止一天，不替他选
  if (near.length + weekdays.length + dates.length !== 1 || /或|到|至|除了|不行|每|上个?(?:周|星期|礼拜)|\d\s*[-~～—–、]\s*\d|以?前|以?后(?!天)/.test(text)) return null;
  if (near.length) {
    const word = near[0][0];
    const days = word === '大后天' ? 3 : word === '后天' ? 2 : word.startsWith('明') ? 1 : 0;
    return { day: dayOf(now + days * DAY_MS), past: false, relative: true };
  }
  if (weekdays.length) {
    const [, which, name] = weekdays[0];
    const want = (WEEK.indexOf(name === '天' ? '日' : name) + 6) % 7;
    const current = (new Date(now).getUTCDay() + 6) % 7;
    const weeks = which === '下下' ? 2 : which === '下' ? 1 : 0;
    // “周三”在周五说，是下一个周三；“这周三”就是已经过了
    const days = want - current + weeks * 7 + (!which && want < current ? 7 : 0);
    return { day: dayOf(now + days * DAY_MS), past: days < 0, relative: true };
  }
  const m = numberOf(dates[0][1]);
  const d = numberOf(dates[0][2]);
  const day = { y: today.y, m, d };
  if (!isReal(day)) return null;
  const gone = (now - at(day)) / DAY_MS;
  if (gone > PAST_DAYS) return { day: { ...day, y: today.y + 1 }, past: false, relative: false };
  return { day, past: gone > 0, relative: false };
}

/** 12月28日 周一 */
export const dayText = (day: Day) => `${day.m}月${day.d}日 周${WEEK[new Date(at(day)).getUTCDay()]}`;
