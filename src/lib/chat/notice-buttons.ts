import { randomBytes } from 'node:crypto';
import type { ChatPeer } from '@/lib/bots/bot-settings';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import { getKvRedis } from '@/lib/data-layer';

/** 提醒下面的按钮：回他、机器人接着答、不用回了。收不到点击的平台会把按钮上的字发回来，所以这几个字也都认得 */

/** botId：说话的人找的是哪个机器人，提醒可能是主人另一个机器人发的。以前记下的没有 */
export type About = ChatPeer & { name: string; botId?: string; /** 他说的那句，几个人里挑时看得出是谁 */ said?: string; /** 什么时候提醒的 */ at?: number; /** 主人看到了他到这时为止说的话 */ seen?: number };
/** reply 回他；more 再说一句；back 交还机器人；done 不用回了 */
export type Act = 'reply' | 'more' | 'back' | 'done';

const LABELS: Record<Act, { zh: string; en: string }> = {
  reply: { zh: '回他', en: 'Reply' },
  more: { zh: '再说一句', en: 'Say more' },
  back: { zh: '机器人接着答', en: 'Resume bot' },
  done: { zh: '不用回了', en: 'Skip reply' },
};
const IN_GROUP = { zh: '回到群里', en: 'Reply' };
export const labelOf = (act: Act, zh: boolean, peerType: ChatPeer['peerType'] = 'contact') => (act === 'reply' && peerType === 'group' ? IN_GROUP : LABELS[act])[zh ? 'zh' : 'en'];

const WORDS: [Act, RegExp][] = [
  ['reply', /^(?:回他|回她|回到群里|再说一句|reply|say more)$/i],
  ['back', /^(?:接着答|继续答|交还|交还给?机器人|让?机器人(?:接着|继续)?答|resume(?: bot)?)[。.!！]?$/i],
  ['done', /^(?:不用回了|skip reply|no reply needed)[。.!！]?$/i],
];
/** 说的是不是按钮上的字 */
export const actOf = (said: string): Act | undefined => WORDS.find(([, words]) => words.test(said))?.[0];

const TAP = 'guest:';
/** 编号前面记着用中文还是英文：过期以后也知道该怎么说 */
const tapOf = (id: string, what: string, zh: boolean) => `${TAP}${zh ? 'z' : 'e'}${id}:${what}`;
const partsOf = (tapped: string) => tapped.slice(TAP.length + 1).split(':');
export const tappedInChinese = (tapped: string) => tapped[TAP.length] === 'z';
const KEEP_SEC = 7 * 24 * 60 * 60;
const keyOf = (token: string) => `bots:notice-tap:${token}`;
type Saved = { via: string; to: string; about: About };

/** to：收到提醒的人，只有他点了才算。按钮里只放编号，不放客人是谁 */
export async function buttonsFor(via: string, to: string, about: About, acts: Act[], zh: boolean): Promise<ReplyButton[]> {
  const token = randomBytes(12).toString('base64url');
  await getKvRedis().set(keyOf(token), JSON.stringify({ via, to, about } satisfies Saved), { ex: KEEP_SEC });
  return acts.map((act) => ({ text: labelOf(act, zh, about.peerType), data: tapOf(token, act, zh), ...(act === 'reply' || act === 'more' ? { asks: true } : {}) }));
}

/** 问“是哪位”时的选项，和那一次问的绑在一起：后来又问了别的，点以前的就不算，免得发错人 */
export const pickOf = (askId: string, choice: string, zh: boolean) => tapOf(askId, choice, zh);
export const readPick = (tapped: string): { askId: string; choice: string } | null => {
  const [askId, choice = ''] = partsOf(tapped);
  return /^(?:[1-9]|cancel)$/.test(choice) ? { askId, choice } : null;
};

export const isNoticeTap = (tapped: string | undefined): tapped is string => Boolean(tapped?.startsWith(TAP));

/** 过期了，或者不是发给他的，返回 null */
export async function readTap(via: string, to: string, tapped: string): Promise<{ act: Act; about: About } | null> {
  const [token, act] = partsOf(tapped);
  const found = await getKvRedis().get<string | Saved>(keyOf(token));
  const saved: Saved | null = typeof found === 'string' ? JSON.parse(found) : found;
  return saved && saved.via === via && saved.to === to && Object.hasOwn(LABELS, act) ? { act: act as Act, about: saved.about } : null;
}
