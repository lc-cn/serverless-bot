/** 话术和拟的回复里要填的空，写成【发货时间】 */
export const blanksIn = (text: string): string[] => text.match(/【[^【】\n]{1,40}】/g) ?? [];

/** 把 {称呼} 换成对方的称呼；不知道时连同后面的逗号一起去掉 */
export const fillName = (text: string, name: string): string =>
  text.replace(/\{(?:称呼|name)\}([ \t]*[，,、]\s*)?/gi, (_, comma: string | undefined) => (name ? name + (comma ?? '') : '')).trimStart();

const FINDERS = [
  // 国内手机号，中间可以有空格或短横线
  { key: 'phone', pattern: /(?<![\d-])1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?![\d-])/g },
  { key: 'email', pattern: /[\w.+-]{1,64}@[a-z\d-]+(?:\.[a-z\d-]+)+/gi },
] as const;

const plain = (value: string) => value.replace(/[ -]/g, '').toLowerCase();

/** 对方自己在聊天里说过、还没存下的电话或邮箱，取最近的一个 */
export function findContact(
  texts: string[],
  known: { values: string[]; ignored: string[] },
): { key: 'phone' | 'email'; value: string } | null {
  const skip = new Set([...known.values, ...known.ignored].map(plain));
  for (const text of texts.toReversed()) {
    for (const { key, pattern } of FINDERS) {
      const value = text.match(pattern)?.findLast((x) => !skip.has(plain(x)));
      if (value) return { key, value };
    }
  }
  return null;
}
