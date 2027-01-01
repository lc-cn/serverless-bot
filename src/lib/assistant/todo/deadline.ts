import { addDays, isDate, makeDate, weekdayOf } from './time';

/** 事情里写着的截止日：“周五前交表”“交回执（1月15日截止）”“最晚明天还书”。只认写明了截止的，认不出返回 null */

const DAY = '(?:(?:\\d{4}年)?\\d{1,2}月\\d{1,2}[日号]?|\\d{1,2}[日号]|(?:下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]|今天|今晚|明天|明晚|后天)';
const CLOCK = '(?:\\s*(?:早上|上午|中午|下午|傍晚|晚上|夜里)?\\s*(?:[\\d一二两三四五六七八九十]{1,3}(?:[点:：][\\d半]{0,2}分?)?)?)';
const BEFORE = new RegExp(`(${DAY})${CLOCK}\\s*(?:之前|以前|前(?![往端台后去面进途程])|截止|到期|为止|止)`);
const AFTER = new RegExp(`(?:截止|最晚|最迟|到期)(?:日期|时间|日)?[是为到：:\\s]*(${DAY})`);

/** from 是设这条的那天，“周五”“15 号”从那天往后算 */
export function deadlineIn(text: string, from: string): string | null {
  const word = (BEFORE.exec(text) ?? AFTER.exec(text))?.[1];
  if (!word) return null;
  const near = { 今天: 0, 今晚: 0, 明天: 1, 明晚: 1, 后天: 2 }[word];
  if (near !== undefined) return addDays(from, near);
  const week = /^(下)?.*[周期拜]([一二三四五六日天])$/.exec(word);
  if (week) {
    const wanted = '一二三四五六日'.indexOf(week[2].replace('天', '日'));
    const today = (weekdayOf(from) + 6) % 7;
    return addDays(from, week[1] ? 7 - today + wanted : (wanted - today + 7) % 7);
  }
  const [, year, month, day] = /^(?:(\d{4})年)?(?:(\d{1,2})月)?(\d{1,2})/.exec(word)!;
  const [y, m] = from.split('-').map(Number);
  const made = (n: number) => (month ? makeDate((year ? Number(year) : y) + n, Number(month), Number(day)) : makeDate(y + Math.floor((m - 1 + n) / 12), ((m - 1 + n) % 12) + 1, Number(day)));
  // 今年、这个月的已经过了，说的是下一个
  return [made(0), ...(year ? [] : [made(1)])].find((x) => isDate(x) && x >= from) ?? null;
}
