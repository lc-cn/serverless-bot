/** 正在想怎么回答的会话，窗口里显示“正在输入”。只在本进程里记，记不到也不影响回复 */
const TYPING_MS = 60_000;
const typing = new Map<string, number>();
const keyOf = (botId: string, visitorId: string) => `${botId}:${visitorId}`;

export function startTyping(botId: string, visitorId: string): void {
  const now = Date.now();
  for (const [key, until] of typing) if (until < now) typing.delete(key);
  typing.set(keyOf(botId, visitorId), now + TYPING_MS);
}
export const stopTyping = (botId: string, visitorId: string) => void typing.delete(keyOf(botId, visitorId));
export const isTyping = (botId: string, visitorId: string) => (typing.get(keyOf(botId, visitorId)) ?? 0) > Date.now();
