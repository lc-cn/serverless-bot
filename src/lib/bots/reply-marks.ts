/** 让模型写在回答末尾、只给主人看的标记，形如 [[NO_ANSWER: 问题]]。发给对方以前都要去掉 */

const NAMES = {
  /** 没有答案，或对方要找真人 */
  NO_ANSWER: 'NO\\\\?[_ ]ANSWER',
  /** 对方着急或不满 */
  UPSET: 'UPSET',
  /** 用到的资料 */
  FROM: 'FROM',
} as const;
export type MarkName = keyof typeof NAMES;

const MARK_END = /\\?[\]】]\\?[\]】](?![\]】])/;
/** 一行里最多处理这么多个标记，后面的整段去掉 */
const MARKS_PER_LINE = 10;

const patterns = Object.fromEntries(
  Object.entries(NAMES).map(([name, word]) => {
    const start = `[[【]\\\\?[[【]\\s{0,3}[*\`]{0,2}${word}`;
    return [
      name,
      {
        mark: new RegExp(`${start}(?![A-Za-z])[*\`]{0,2}`, 'i'),
        /** 内容写成了几行 */
        multiline: new RegExp(`${start}[^\\n\\]】]{0,500}(?:\\n[^\\n\\]】]{0,300}){1,4}[\\]】]\\\\?[\\]】]`, 'gi'),
      },
    ];
  }),
) as Record<MarkName, { mark: RegExp; multiline: RegExp }>;

/** 去掉末尾包着标记的空白和 Markdown 符号；逐字检查，很长的空白也不会变慢 */
function trimDecoration(text: string): string {
  let end = text.length;
  while (end > 0 && /[`*\\\s]/.test(text[end - 1])) end--;
  return text.slice(0, end);
}

/** 很重的话才算，“怎么退款”这样的不算 */
const ANGRY = /投诉|举报|曝光|骗子|骗人|差评|报警|忍无可忍|太过分|垃圾(?:店|服务|客服|公司|产品|东西)|\b(?:scam(?:mers?)?|fraud|unacceptable|ridiculous|furious|disgusting|file a complaint)\b/i;

/** 机器人停着时没有 AI 在看，靠字面认出发火的话，返回那个词 */
export const angryWord = (text: string): string | null => ANGRY.exec(text)?.[0] ?? null;

/** 只是道谢、应一声，不用再回 */
const THANKS = /^(?:(?:好的?|好呀|好嘞|行|嗯|哦|ok(?:ay)?|谢谢(?:你|您|老板)?|多谢|感谢|谢啦|收到|知道了|明白了?|辛苦了|再见|拜拜|thanks?(?: you)?|thx|got it|bye)[\s,，。.!！~～、\p{Extended_Pictographic}\uFE0F]*)+$/iu;
export const isJustThanks = (text: string): boolean => text.length <= 40 && THANKS.test(text.trim());

/** 去掉回答里的标记；text 为 null 表示没有标记，空字符串表示有标记但没写内容 */
export function takeMark(content: string, name: MarkName): { content: string; text: string | null } {
  const { mark: MARK, multiline } = patterns[name];
  if (!MARK.test(content)) return { content, text: null };
  let found = '';
  const joined = content.replace(multiline, (mark) => mark.replace(/\n/g, ' '));
  const lines = joined.split('\n').map((line) => {
    let kept = '';
    let rest = line;
    for (let i = 0; ; i++) {
      const mark = MARK.exec(rest);
      if (!mark) return kept + rest;
      kept += trimDecoration(rest.slice(0, mark.index));
      rest = rest.slice(mark.index + mark[0].length);
      const end = MARK_END.exec(rest);
      const text = end ? rest.slice(0, end.index) : rest;
      found ||= text.replace(/^\s*[:：]/, '').replace(/\s+/g, ' ').trim();
      if (!end || i === MARKS_PER_LINE) return kept;
      rest = rest.slice(end.index + end[0].length).replace(/^[`*]{1,3}/, '');
    }
  });
  const text = lines.join('\n').trim();
  // 只剩引用、列表或代码块的符号时等于没有回答
  return { content: /[\p{L}\p{N}]/u.test(text) ? text : '', text: found };
}

/** 加在私聊的要求后面，让模型顺便看出对方是不是着急了，不多花一次请求 */
export const UPSET_PROMPT =
  '如果对方明显着急、生气或失望（例如催了几次、抱怨、说要退款或投诉），照常回答，并在最后另起一行写 [[UPSET: 原因]]，用一句话说清发生了什么，例如“催了 3 次发货，说再不发就退款”。这一行只给机器人主人看。只是普通提问、随口一说时不要写。';
