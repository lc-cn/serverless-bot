/** 话术和拟的回复里要填的空，写成【发货时间】 */
export const blanksIn = (text: string): string[] => text.match(/【[^【】\n]{1,40}】/g) ?? [];

/**
 * 把 {称呼} 换成对方的称呼。不知道时：在一句话开头就去掉，后面跟着标点也去掉；
 * 夹在句子中间去掉会不通顺，留成要填的空。
 */
export const fillName = (text: string, name: string): string =>
  text
    .replace(/\{(称呼|name)\}/gi, (token, word: string, at: number) => {
      if (name) return name;
      const starts = /(?:^|[。！？!?\n.])\s*$/.test(text.slice(0, at));
      const next = text.slice(at + token.length);
      return (starts && /^\s*[，,、你您]/.test(next)) || /^\s*(?:[，,、。！？!?.\n]|$)/.test(next) ? '\0' : `【${word}】`;
    })
    // 开头的去掉后不留逗号，中间的不留多余的空格
    .replace(/(^|[。！？!?\n.]\s*)\0\s*[，,、]?\s*/g, '$1')
    .replace(/ ?\0/g, '')
    .trimStart();

const FINDERS = [
  // 国内手机号，中间可以有空格或短横线，前面可以有 +86；网址和单号里的不算
  { key: 'phone', pattern: /(?<=(?:^|[^\da-z/=.-])(?:\+?86[ -]?)?)(?<!单号?[\s:：是]{0,3})1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?![\d-])/gi },
  { key: 'email', pattern: /[\w.+-]{1,64}@[a-z\d-]+(?:\.[a-z\d-]+)*\.(?!(?:png|jpe?g|gif|webp|svg)\b)[a-z]{2,}(?![\w-])/gi },
] as const;

const plain = (value: string) => value.replace(/[ -]/g, '').toLowerCase();

/** 对方自己在聊天里说过、还没存下的电话或邮箱，取最近的一个 */
export function findContact(
  texts: string[],
  known: { values: string[]; ignored: string[] },
  only?: 'phone' | 'email',
): { key: 'phone' | 'email'; value: string } | null {
  const skip = new Set([...known.values, ...known.ignored].map(plain));
  for (const text of texts.toReversed()) {
    for (const { key, pattern } of FINDERS) {
      if (only && key !== only) continue;
      const value = text.match(pattern)?.findLast((x) => !skip.has(plain(x)));
      if (value) return { key, value };
    }
  }
  return null;
}

/** 问的是我们的号码，或说的是订单、快递、别人的 */
const NOT_THEIRS = /[你您](?:们|家|店|的)*.{0,4}(?:电话|手机|号码|邮箱)|贵[店司]|订单|单号|快递|\b(?:your|order|tracking)\b/i;
const THEIRS = /我(?:的|是)?.{0,4}(?:电话|手机|号码|邮箱|联系)|(?:电话|手机号?|联系方式|号码|邮箱)[是为\s:：]*$|打给我|联系我|\b(?:my|call me|reach me|phone|mobile|email)\b/i;
/** 除了号码只有几个字，例如“林小姐 138…” */
const FEW_WORDS = 12;

/** 看得出是对方留的自己的联系方式，可以不问主人直接记下；拿不准的由主人在资料里点一下 */
export function leftContact(text: string, known: { values: string[]; ignored: string[] }, key: 'phone' | 'email'): string | null {
  const value = findContact([text], known, key)?.value;
  if (!value) return null;
  const [before, ...after] = text.split(value);
  const rest = [before, ...after].join('');
  if (NOT_THEIRS.test(rest)) return null;
  return THEIRS.test(before) || rest.replace(/[\s\p{P}]/gu, '').length <= FEW_WORDS ? value : null;
}
