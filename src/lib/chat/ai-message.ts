import { AsyncLocalStorage } from 'node:async_hooks';
import type { Message } from '@/types';
import { messageText } from './message-text';
import { AI_MESSAGE } from './owner-message';

/** 正在发的这条是不是 AI 答的。网页聊天在发送时就写进记录，所以要一路带到那里 */
const sending = new AsyncLocalStorage<boolean>();

/** 这句话里有没有 AI 刚答的内容，流程可能在前后加了别的字 */
export const isFromAi = (message: Message, answers: ReadonlySet<string>): boolean => {
  if (answers.size === 0) return false;
  const text = messageText(message);
  return [...answers].some((x) => text.includes(x));
};

export const sendAs = <T>(ai: boolean, send: () => Promise<T>): Promise<T> => sending.run(ai, send);

/** 正在发的这条是不是 AI 答的 */
export const isAiSending = () => sending.getStore() === true;

/** 机器人发的消息存进记录时用的编号 */
export const newBotMessageId = () => `${sending.getStore() ? AI_MESSAGE : 'bot-'}${crypto.randomUUID()}`;
