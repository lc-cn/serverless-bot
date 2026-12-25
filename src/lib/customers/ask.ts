import { z } from 'zod';
import { FIELD_KEYS } from './fields';

/** 机器人依次问几项资料，每句回答算哪一项。只管怎么问怎么记，不碰数据库；浏览器和服务端共用 */

export const MAX_ASKS = 8;
export const MAX_ASK_LABEL = 40;
/** 都换成一句话能答完的，免得客人不想填 */
export const ASK_KEYS = [...FIELD_KEYS, 'custom'] as const;

/** 画布上没填完也能保存 */
export const AskItemSchema = z.object({
  key: z.enum(ASK_KEYS),
  /** 记在客户资料里、发给主人时写的名称 */
  label: z.string().max(MAX_ASK_LABEL),
  question: z.string().max(300),
});
export type AskItem = z.infer<typeof AskItemSchema>;

const AnswerSchema = AskItemSchema.pick({ key: true, label: true }).extend({ value: z.string().max(300) });
export type Answer = z.infer<typeof AnswerSchema>;

export const AskingSchema = z.object({
  left: z.array(AskItemSchema).min(1).max(MAX_ASKS),
  got: z.array(AnswerSchema).max(MAX_ASKS),
  /** 开始问之前客人说的那句话 */
  said: z.string().max(8000),
  /** 答得不对，或者岔开说了别的，一共几次 */
  misses: z.number().int().min(0),
});
export type Asking = z.infer<typeof AskingSchema>;

/** 名称和问的话都写了，名称不重复 */
export const goodAsks = (items: AskItem[]) =>
  items.length > 0 &&
  items.every((x) => x.label.trim() && x.question.trim()) &&
  new Set(items.map((x) => (x.key === 'custom' ? `custom:${x.label.trim()}` : x.key))).size === items.length;

/** 称呼、电话这些已经知道的不再问；自己加的（几位、哪天）每次都可能不同，要问 */
export function beginAsking(items: AskItem[], known: { key: string; value: string }[], said: string): { left: AskItem[]; got: Answer[]; said: string; misses: 0 } {
  const valueOf = (item: AskItem) => (item.key === 'custom' ? undefined : known.find((x) => x.key === item.key && x.value)?.value);
  return {
    left: items.filter((x) => !valueOf(x)),
    got: items.flatMap(({ key, label, ...x }) => {
      const value = valueOf({ key, label, ...x });
      return value ? [{ key, label, value: value.slice(0, 300) }] : [];
    }),
    said: said.slice(0, 8000),
    misses: 0,
  };
}

/** 客人说的那句话，下面一行一项写上问到的 */
export const withAnswers = ({ said, got }: Pick<Asking, 'said' | 'got'>) => {
  const colon = got.some((x) => /\p{Script=Han}/u.test(x.label)) ? '：' : ': ';
  return [said, ...got.map((x) => `${x.label}${colon}${x.value}`)].filter(Boolean).join('\n');
};

const MAX_MISSES = 3;
const END = String.raw`[\s。.!！~～]*$`;
const CANCEL = new RegExp(`^\\s*(取消|算了|不填了|不用了|不报了|不约了|不想填|cancel|stop|never ?mind)${END}`, 'i');
const SKIP = new RegExp(`^\\s*(跳过|不方便(说|给|透露)?|保密|skip|pass)${END}`, 'i');
/** 问电话、邮箱时说“没有”就是跳过；问“有忌口吗”时说“没有”是回答 */
const NONE = new RegExp(`^\\s*(没有|没|无|none|no|i don'?t have (one|any))${END}`, 'i');
const QUESTION = /[?？][\s~～]*$|[吗呢嘛][\s。~～]*$|(多少钱|怎么走|怎么卖)[\s。]*$/;

function valueFrom(key: AskItem['key'], text: string): string | null {
  if (key === 'phone') {
    const value = text.match(/\+?\(?\d[\d\s().-]{4,22}\d/)?.[0].trim();
    const digits = value?.replace(/\D/g, '').length ?? 0;
    return value && digits >= 6 && digits <= 15 ? value : null;
  }
  if (key === 'email') return text.match(/[\w.+-]{1,64}@[a-z\d-]+(?:\.[a-z\d-]+)+/i)?.[0] ?? null;
  const value = text.trim();
  return value ? Array.from(value).slice(0, 300).join('') : null;
}

const isChinese = (item: AskItem) => /\p{Script=Han}/u.test(item.question);
const again = (item: AskItem) => {
  const zh = isChinese(item);
  const what = item.key === 'email' ? (zh ? '这个邮箱' : 'That email') : zh ? '这个号码' : 'That number';
  return zh ? `${what}好像不对，再发一次？不方便的话回复「跳过」。` : `${what} doesn't look right. Could you send it again? Or reply SKIP.`;
};

export type Turn =
  /** 接着问，或请他重说。saved：这一句答了哪一项 */
  | { do: 'ask'; say: string; asking: Asking; saved?: Answer }
  /** 问完了，走后面的步骤 */
  | { do: 'done'; asking: Omit<Asking, 'left'>; saved?: Answer }
  /** 说的是别的：先照常回答，再问一遍。没有 asking 就不再问了 */
  | { do: 'aside'; asking?: Asking }
  | { do: 'cancel'; say: string };

/** other：这句话是在找别的回复，例如点了按钮、要找真人 */
export function takeAnswer(asking: Asking, text: string, other = false): Turn {
  const [item, ...left] = asking.left;
  if (CANCEL.test(text)) return { do: 'cancel', say: isChinese(item) ? '好的，那先不填了。需要时再跟我说。' : "No problem, we'll leave it there. Just tell me if you need it later." };
  const next = (saved?: Answer): Turn => {
    const got = saved ? [...asking.got, saved] : asking.got;
    const { said, misses } = asking;
    return left.length ? { do: 'ask', say: left[0].question, asking: { left, got, said, misses }, saved } : { do: 'done', asking: { got, said, misses }, saved };
  };
  const strict = item.key === 'phone' || item.key === 'email';
  if (SKIP.test(text) || (strict && NONE.test(text))) return next();
  const missed = { ...asking, misses: asking.misses + 1 };
  const value = valueFrom(item.key, text);
  // 号码写在问句里也算答了：“13800000000 可以吗？”
  if (other || !(strict && value)) {
    if (other || QUESTION.test(text)) return { do: 'aside', asking: missed.misses < MAX_MISSES ? missed : undefined };
  }
  if (value) return next({ key: item.key, label: item.label.trim(), value });
  // 说了几次都不对，按平时的方式回答，不一直追着问
  return missed.misses < MAX_MISSES ? { do: 'ask', say: strict ? again(item) : item.question, asking: missed } : { do: 'aside' };
}
