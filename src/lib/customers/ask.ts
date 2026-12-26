import { z } from 'zod';
import { dayText, readDay, todayIn } from './day';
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
  /** 上一句没有当成回答的话 */
  aside: z.string().max(300).optional(),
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

/** 只问了怎么称呼的，不算有事找主人 */
export const isWorthTelling = (got: Pick<Answer, 'key'>[]) => got.some((x) => x.key !== 'callName');

const MAX_MISSES = 3;
const END = String.raw`[\s。.!！~～]*$`;
/** 最后一小句是这些就不填了：“算了，不约了”“临时有事，下次吧”。“算了，还是周六吧”不是 */
const CANCEL = /^(?:还是|[那就先我们帮想要都])*(?:取消(?:吧|了|预约|报名){0,3}|退订|算了吧?|不(?:填|报|约|想填|想报|想约)了?吧?|不想?[来去]了吧?)$/;
/** 前面说了几位、哪天的，这些是回答的一部分：“4 位，以后再说” */
const LATER = /^(?:还是|[那就先我想要都])*(?:下次|改天|以后)(?:吧|再(?:说|约|来)吧?)$/;
const CANCEL_EN = /^(?:please )?(?:cancel(?: it)?|stop|unsubscribe|never ?mind|forget it)$/i;
/** 问“要停车位吗”时说“不用了”是回答 */
const NO_NEED = /^(不用|不要|不需要|我?不[来去])了?$/;
const POLITE = /^(谢谢(你|您|啦|了)?|多谢|不好意思|抱歉|麻烦了|thanks?|thank you|sorry)$/i;
const SKIP = new RegExp(`^\\s*(跳过|不方便(说|给|透露)?|保密|skip|pass)${END}`, 'i');
/** 问电话、邮箱时说“没有”就是跳过；问“有忌口吗”时说“没有”是回答 */
const NONE = new RegExp(`^\\s*(没有|没|无|none|no|i don'?t have (one|any))${END}`, 'i');
const QUESTION = /[?？][\s~～]*$|[吗呢嘛][\s。~～]*$|[吗呢?？][，,。\s]{0,3}(?:谢谢|多谢|thanks?)/i;
/** 没写问号的问题：“你们几点关门”“有没有停车位” */
const ASKS = /请问|有没有|能不能|可不可以|是不是|多少钱|怎么|几点|在哪|哪里|哪儿|为什么|什么时候|^(?:how|what|where|when|why|who|which|do you|does|is there|are you|are there|can i|can you)\b/i;
const ANY_WILL_DO = /都行|都可以|都好|都ok|随便|不知道|无所谓|没问题|没定/i;
/** 问的就是对方有什么问题、需求，怎么说都是回答 */
const OPEN = /问题|咨询|了解什么|需求|要求|情况|原因|备注|留言|[以能]帮[您你]|帮[到忙助]|(?:什么|哪些)(?:需要|事)|\b(?:questions?|issues?|problems?|requests?|reason|notes?|message|anything else|help you|help with)|what do you need\s*[?？]?$/i;
const isQuestion = (item: AskItem, text: string) => {
  const open = item.key === 'custom' && OPEN.test(item.label + item.question);
  return !open && (QUESTION.test(text) || (ASKS.test(text) && !ANY_WILL_DO.test(text)));
};
/** “3 位，可以吗？”“周六行吗”里前半句是回答 */
const OK_ASK = /[\s，,]*(可以|行|好|ok)(的)?(吗|么|嘛|不|吧)?[\s?？~～]*$/i;
const HAS_AMOUNT = /[\d二两三四五六七八九十]|一[个位人]|今天|明天|后天|(?:周|星期|礼拜)[一二三四五六日天末]/;
const HELLO = new RegExp(`^\\s*(你好|您好|哈喽|在吗|hi|hello|hey|/\\w+)${END}`, 'i');
const YES = new RegExp(`^\\s*(好|好的|好啊|可以|行|嗯+|哦+|收到|ok|okay|yes|sure)${END}`, 'i');
/** 平台把图片、贴纸这些写成的占位文字 */
const STICKER = /\[贴纸[^[\]]*\]/g;
const MEDIA = /\[(?:贴纸|图片|语音|音频|视频|文件|附件|链接)[^[\]]*\]/g;
/** 位置里的数字不是电话；这些也都不是名字 */
const PLACE = /^\[(?:位置|投票|清单)\]/;
const CARD = /^\[(?:位置|投票|清单|名片)\]/;
/** 这一项就是要对方发图片或文件 */
const WANTS_MEDIA = /图|照片|文件|截屏|凭证|身份证|证件|简历|收据|发票|receipt|resume|语音|视频|photo|picture|image|screenshot|file|video/i;
/** 这一项问的也可能是号码 */
const WANTS_NUMBER = /电话|手机|号|联系|微信|phone|mobile|number|contact|wechat|whatsapp/i;
/** “9 分钟后”“明天下午”说的是时间，不是名字 */
const WHEN = /^(?:大约|大概)?[\d一二两三四五六七八九十半]+\s*(?:个)?(?:半?(?:分钟|小时|钟头)|天[后内]|点(?:半|钟|到|左右|前|后|\d|$))|^(?:今天|明天|后天|今晚|明晚|上午|下午|晚上)/;
/** 号码前面只有“我的手机号是”“换个号码”这类话 */
const JUST_NUMBER = /^(?:[我的新换个重发一下手机电话号码是这：:，,\s]*|(?:my )?(?:new )?(?:phone )?(?:number)?(?: is)?:?\s*)$/i;
const WRONG = /错|应该是|改成|wrong|typo/i;
const MOBILE = /^(\D{0,40})(1[3-9]\d[ -]?\d{4}[ -]?\d{4})\D{0,4}$/;

function isCancel(item: AskItem, text: string): boolean {
  if (CANCEL_EN.test(text.trim().replace(/[\s.!~]+$/, ''))) return true;
  const parts = text.split(/[，,。!！~～；;\n]+/).map((x) => x.trim()).filter(Boolean);
  while (parts.length > 1 && POLITE.test(parts.at(-1)!)) parts.pop();
  const last = parts.pop() ?? '';
  return CANCEL.test(last) || (LATER.test(last) && !parts.some((x) => HAS_AMOUNT.test(x))) || (item.key !== 'custom' && NO_NEED.test(last));
}

/** “我要取消预订”“不想约了”：说到了开始问资料的词，但不是要开始。问能不能取消、说以后可能要改的不算 */
const CALLS_OFF = new RegExp(
  [
    String.raw`^(?:你好|您好|请|麻烦|帮|给|把|我们?|想|需?要|得|先|临时|突然|家里|有点?事|这个|那个|的|今天|明天|后天|(?:周|星期)[一二三四五六日天]|预约|预订|报名|订单?|单子)*(?:取消|退掉|改期|推迟|延期|(?:改|换)(?:一下|个|下)?(?:预约|预订)?的?(?:时间|日期|日子)|(?:改|换)[到成])`,
    String.raw`^[^想要]*不(?:想|要|用|能)?再?(?:约|订|定|报名|报|预约|预订|来|去)了`,
    String.raw`^我?们?不想再?(?:约|订|定|报名|报|预约|预订|来|去)了?`,
    String.raw`^(?:hi,? |hello,? |please |i |we |i['’]d |we['’]d |want |need |would |like |to |can you |could you )*(?:cancel|reschedule|postpone)\b`,
  ].join('|'),
  'i',
);
/** 问怎么取消、收不收费，或者取消了再约一次，都不是单纯要取消 */
const ASKS_HOW = /怎么|怎样|如何|多少|收费|扣|规则|政策|重新(?:预?约|预?订|报名)|\bhow\b|\bfee\b/i;
/** 这一句是要开始的：“先预约一下”“想重新预约” */
const BOOKS = /(?:想|要|先|重新|再|来|帮我).{0,4}(?:约|订|定|报名)/;
export function cancelsAsk(text: string): boolean {
  const parts = text.split(/[，,。!！~～；;\n]+|(?<=\p{Script=Han})\s+(?=\p{Script=Han})/u).map((x) => x.trim().replace(/[，,\s]*(?:好|行|可以|麻烦了?)[吗么嘛]?[?？]*$/, '')).filter(Boolean);
  if (ASKS_HOW.test(text) || !parts.some((x) => CALLS_OFF.test(x) && !/[吗呢么?？]\s*$/.test(x.replace(/^((?:can|could) you .*)\?$/i, '$1')))) return false;
  return !parts.some((x) => BOOKS.test(x) && !CALLS_OFF.test(x) && !/不/.test(x));
}

/** 这一项问的是接下来要来、要送的哪一天。坏的、买的、上次的这些本来就是过去的 */
const ASKS_WHEN = /哪天|哪一天|几号|日期|什么时候|何时|时间|周几/;
const TO_COME = /来|到店|入住|约|送|取|上门|出发|去|安排|方便|用餐|聚餐|上课|试听|参观|开始[?？\s]*$|举办|要货|需要/;
const PAST_DAY = /生日|出生|上次|之前|以前|曾|购买|下单|发生|毕业|[来约取送去到订]的(?!时间|日期|日子)|[了过的][?？\s]*$/;
const asksDay = ({ key, label, question }: AskItem) =>
  key === 'custom' && ASKS_WHEN.test(label + question) && TO_COME.test(label + question) && !PAST_DAY.test(label) && !PAST_DAY.test(question);

function valueFrom({ key, label, question }: AskItem, text: string): string | null {
  if (key === 'phone') {
    if (PLACE.test(text)) return null;
    const value = text.match(/\+?\(?\d[\d\s().-]{4,22}\d/)?.[0].trim();
    const digits = value?.replace(/\D/g, '') ?? '';
    // 像手机号但少了几位
    if (/^1[3-9]/.test(digits) && !value!.startsWith('+') && digits.length < 11) return null;
    return digits.length >= 6 && digits.length <= 15 ? value! : null;
  }
  if (key === 'email') return text.match(/[\w.+-]{1,64}@[a-z\d-]+(?:\.[a-z\d-]+)+/i)?.[0] ?? null;
  let value = text.replace(key === 'custom' && WANTS_MEDIA.test(label + question) ? STICKER : MEDIA, '').trim();
  if (HELLO.test(value)) return null;
  if (key === 'callName') {
    if (CARD.test(value)) return null;
    value = value.replace(/^(你好|您好)?[，,\s]*(我的名字(是|叫)|我叫|我是|叫我|免贵姓|我?姓|(my name is|i['’]m|i am|call me)\s)\s*/i, '').replace(/[\s。.!！~～]+$/, '');
    if (YES.test(value) || /^[\d\s+-]+$/.test(value) || WHEN.test(value)) return null;
  }
  return value ? Array.from(value).slice(0, 300).join('') : null;
}

const isChinese = (item: AskItem) => /\p{Script=Han}/u.test(item.question);
const again = (item: AskItem) => {
  const zh = isChinese(item);
  const what = item.key === 'email' ? (zh ? '这个邮箱' : 'That email') : zh ? '这个号码' : 'That number';
  return zh ? `${what}好像不对，再发一次？不方便的话回复「跳过」。` : `${what} doesn't look right. Could you send it again? Or reply SKIP.`;
};
/** 岔开问的事没有人回答时说的。next：接着问的那一项 */
export const answerLater = (item: AskItem, next: boolean) => {
  const later = isChinese(item) ? '这个问题稍后有人回复你。' : 'Someone will get back to you on that.';
  return next ? `${later}\n${item.question}` : later;
};

export type Turn =
  /** 接着问，或请他重说。saved：这一句答了哪一项 */
  | { do: 'ask'; say: string; asking: Asking; saved?: Answer }
  /** 问完了，走后面的步骤 */
  | { do: 'done'; asking: Omit<Asking, 'left'>; saved?: Answer }
  /** 说的是别的：先照常回答，再问一遍。没有 asking 就不再问了 */
  | { do: 'aside'; asking?: Asking }
  | { do: 'cancel'; say: string };

/** 这句话不像回答：要找真人；正好是别的回复要的词（多半是点了按钮）；又说了一遍开始时的词 */
export type Other = 'human' | 'word' | 'again';

/** timeZone：商家所在的时区，用来算“后天”是哪天 */
export function takeAnswer(asking: Asking, text: string, other?: Other, timeZone = 'Asia/Shanghai', now = new Date()): Turn {
  const [item, ...left] = asking.left;
  const { said } = asking;
  // “改到周日”可能就是回答，只有说了取消、不来才算
  if (isCancel(item, text) || (/取消|退掉|不|cancel/i.test(text) && cancelsAsk(text))) return { do: 'cancel', say: isChinese(item) ? '好的，那先不填了。需要时再跟我说。' : "No problem, we'll leave it there. Just tell me if you need it later." };
  const next = (saved?: Answer): Turn => {
    const got = saved ? [...asking.got, saved] : asking.got;
    return left.length ? { do: 'ask', say: left[0].question, asking: { left, got, said, misses: 0 }, saved } : { do: 'done', asking: { got, said, misses: 0 }, saved };
  };
  const strict = item.key === 'phone' || item.key === 'email';
  if (SKIP.test(text) || (strict && NONE.test(text))) return next();
  const missed = { ...asking, misses: asking.misses + 1, aside: text.slice(0, 300) };
  const goOn = missed.misses < MAX_MISSES;
  // 刚才的号码发错了，补发一个对的
  const old = asking.got.find((x) => x.key === 'phone');
  const [, before = '', number] = text.match(MOBILE) ?? [];
  // 只发来一个号码，或者说了刚才的不对。“请打我同事的手机 139…”是回答
  const fixed = item.key !== 'phone' && (WRONG.test(text) || (JUST_NUMBER.test(before) && !WANTS_NUMBER.test(item.label + item.question))) && number;
  if (old && fixed && fixed !== old.value) {
    const saved = { ...old, value: fixed };
    return { do: 'ask', say: item.question, asking: { ...asking, got: asking.got.map((x) => (x === old ? saved : x)) }, saved };
  }
  const plain = item.key === 'custom' && isQuestion(item, text) ? text.replace(OK_ASK, '') : text;
  const answered = plain !== text && HAS_AMOUNT.test(plain) && !/[不能]/.test(plain) && !isQuestion(item, plain);
  const value = valueFrom(item, answered ? plain : text);
  // 当成了找别的回复或者反问，又原样说一遍：就是回答
  const insists = item.key === 'custom' && other !== 'human' && asking.aside === text.slice(0, 300);
  if (other === 'again' && !insists) return goOn ? { do: 'ask', say: item.question, asking: missed } : { do: 'aside' };
  const aside = other ? other === 'human' || !insists : !insists && !answered && !(strict && value) && isQuestion(item, text);
  if (aside) return { do: 'aside', asking: goOn ? missed : undefined };
  if (value) {
    const when = asksDay(item) ? readDay(value, todayIn(timeZone, now)) : null;
    // 又说一遍就照他说的记
    if (when?.past && goOn && asking.aside !== text.slice(0, 300)) {
      return { do: 'ask', say: `${dayText(when.day)}已经过了，再说一下是哪天？`, asking: missed };
    }
    return next({ key: item.key, label: item.label.trim(), value: when?.relative ? `${value}（${dayText(when.day)}）` : value });
  }
  // 说了几次都不对，按平时的方式回答，不一直追着问
  return goOn ? { do: 'ask', say: strict ? again(item) : item.question, asking: missed } : { do: 'aside' };
}
