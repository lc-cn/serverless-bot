/** 群发的规则，页面和服务器都用 */

export const MAX_BROADCAST_TEXT = 1000;
/** 一次最多发给这么多人，最近聊过的优先；群也是 */
export const MAX_AUDIENCE = 5000;
/** 每个机器人 24 小时内最多群发几次 */
export const MAX_PER_DAY = 10;

/**
 * 两条之间隔多久，单位毫秒。
 * Telegram 所有聊天合计约每秒 30 条，留一半给平时的回复；QQ 未认证的机器人每分钟 30 条主动消息。
 * https://core.telegram.org/bots/faq
 * https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html
 */
const GAP_MS: Record<string, number> = { telegram: 70, discord: 300, qq: 2100 };
export const gapOf = (platform: string) => GAP_MS[platform] ?? 2100;

/** 发给个人的群发，末尾告诉对方怎么不再接收。语言跟着内容走 */
export const optOutLine = (text: string) =>
  /\p{Script=Han}/u.test(text) ? '（不想再收到这类消息，回复「退订」）' : '(To stop these messages, reply STOP)';

export const withOptOut = (text: string) => `${text}\n\n${optOutLine(text)}`;

const said = (words: string) => new RegExp(`^[「“"']?(?:${words})[」”"'。.!！]?$`, 'i');
const LEAVE = said('退订|td|stop|unsubscribe');
const RETURN = said('订阅|subscribe');

/** 对方说的是不是退订或重新订阅 */
export function optOutWord(text: string): 'leave' | 'return' | null {
  const word = text.trim();
  return LEAVE.test(word) ? 'leave' : RETURN.test(word) ? 'return' : null;
}
