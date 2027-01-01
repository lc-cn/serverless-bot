import type { Feature, Reminding } from '../registry';

/** 晚了这么久才发的，写明晚了多久 */
export const LATE_MS = 5 * 60_000;

/** 提醒。现在只有最基本的：到点叫一次，写明晚了多久。规则、重复、按钮和再叫还没做 */
export const todo: Feature & Reminding = {
  key: 't',
  async execute() {
    throw new Error('not ready');
  },
  advance: () => ({ remindAt: null }),
  compose(items, _person, now) {
    const zh = items.some((x) => /\p{Script=Han}/u.test(x.text ?? '')) || items.every((x) => x.text === null);
    const lines = items.map(({ text, dueAt }) => {
      const minutes = Math.round((now - (dueAt ?? now)) / 60_000);
      const late = minutes * 60_000 < LATE_MS ? '' : zh ? `（晚了${minutes < 60 ? `${minutes}分钟` : `${Math.round(minutes / 60)}小时`}）` : ` (${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`} late)`;
      return `${text ?? (zh ? '有一条提醒读不出来了，请到网页上看' : 'A reminder could not be read. Please check the website')}${late}`;
    });
    return { text: lines.length === 1 ? `⏰ ${lines[0]}` : [zh ? '⏰ 刚才没能准时叫你：' : '⏰ I could not remind you on time:', ...lines.map((x) => `· ${x}`)].join('\n') };
  },
};
