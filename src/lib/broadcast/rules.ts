/** 群发的规则，页面和服务器都用 */

export const MAX_BROADCAST_TEXT = 1000;
/** 一次最多发给这么多人，最近聊过的优先；群也是 */
export const MAX_AUDIENCE = 5000;
/** 最多提前多少天约好 */
export const MAX_DAYS_AHEAD = 60;
/** 每个机器人最多同时约着几次 */
export const MAX_PLANNED = 20;
/** 每个机器人 24 小时内最多群发几次 */
export const MAX_PER_DAY = 10;

/**
 * 两条之间隔多久，单位毫秒。
 * Telegram 所有聊天合计约每秒 30 条，留一半给平时的回复；QQ 未认证的机器人每分钟 30 条主动消息。
 * https://core.telegram.org/bots/faq
 * https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html
 */
const GAP_MS: Record<string, number> = { telegram: 70, discord: 300, qq: 2100, line: 70 };
export const gapOf = (platform: string) => GAP_MS[platform] ?? 2100;

/** 发给个人的群发，末尾告诉对方怎么不再接收。语言跟着内容走 */
export const optOutLine = (text: string) =>
  /\p{Script=Han}/u.test(text) ? '（不想再收到这类消息，回复「退订」）' : '(To stop these messages, reply STOP)';

export const withOptOut = (text: string) => `${text}\n\n${optOutLine(text)}`;

const said = (words: string) => new RegExp(`^[「“"'/]?(?:${words})(?:[\\s,，、」”"'。.!！~～]*(?:谢谢|謝謝|thanks|thank you))?[\\s」”"'。.!！~～]*$`, 'i');
const LEAVE = said(
  [
    '(?:请|請|我要|帮我|幫我|回复|回覆)?(?:退订|退訂|取消订阅|取消訂閱|取消接收|停止群发|停止发送)(?:群发|消息)?',
    '(?:请|請)?(?:不要|别|別)再?(?:给我|給我)?群?(?:发|發)了?(?:这种|这类)?(?:消息)?了',
    '不想再?收到(?:这种|这类)?(?:消息)?了?',
    'td',
    '(?:please )?stop(?: it| please| all| messages| these messages| (?:sending|messaging)(?: me)?(?: (?:these|this|those))?(?: messages?)?)?',
    '(?:please )?unsubscribe(?: me| please)?',
  ].join('|'),
);
const RETURN = said('(?:重新|恢复)?(?:订阅|訂閱)|start|(?:please )?(?:re)?subscribe(?: again| please)?');

/** 对方说的是不是退订或重新订阅 */
export function optOutWord(text: string): 'leave' | 'return' | null {
  const word = text.trim();
  // Telegram 每次重新打开聊天都会发 /start，不算重新订阅
  if (word.length > 60 || word === '/start') return null;
  return LEAVE.test(word) ? 'leave' : RETURN.test(word) ? 'return' : null;
}
