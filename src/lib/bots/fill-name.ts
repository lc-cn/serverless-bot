import { fillName as fillBlank } from '@/lib/customers/text';

/** ${name} 是流程里的变量，不是名字 */
const NAME = /(?<!\$)\{\s*(名字|称呼|name)\s*\}/gi;

export const hasName = (text: string) => text.search(NAME) >= 0;

/** 机器人自己发的话里写的 {名字}、{称呼} 换成对方的名字；不知道时去掉，不留空。名字里的 $ 换成全角，免得被当成变量 */
export function fillName(text: string, name?: string | null): string {
  if (!hasName(text)) return text;
  if (name) return text.replace(NAME, () => name.replaceAll('$', '＄'));
  // “你好，{名字}！”没有名字时，前面的逗号也不要
  const tidy = text.replace(NAME, '{称呼}').replace(/[，,、 ]+\{称呼\}(?=\s*(?:[，,。！!？?.\n]|$))/g, '');
  return fillBlank(tidy, '').replaceAll('【称呼】', '');
}
