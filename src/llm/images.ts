import { LlmHttpError, type ChatMessage, type LlmChatResult } from './types';

/** 去掉图片也许就能回答：模型服务说请求不对（各家用的状态码不同），或内置模型的额度只够文字 */
function mayWorkWithoutImages(error: unknown): boolean {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (['USER_QUOTA_EXHAUSTED', 'SITE_BUDGET_EXHAUSTED'].includes(String((e as { code?: unknown }).code))) return true;
    // 密钥、欠费、超时、限流和服务繁忙和图片无关
    if (e instanceof LlmHttpError) return ![401, 402, 408, 429, 502, 503, 504, 529].includes(e.status);
  }
  return false;
}

/** 把一段话加进系统提示 */
function withNote(messages: ChatMessage[], note: string): ChatMessage[] {
  if (!note) return messages;
  const [first, ...rest] = messages;
  return first?.role === 'system'
    ? [{ role: 'system', content: `${first.content}\n\n${note}` }, ...rest]
    : [{ role: 'system', content: note }, ...messages];
}

/**
 * 带着图片请求模型；看不了图片时去掉图片再请求一次。
 * 没有地方能查到用户填写的模型是否支持图片，所以用试的，用户不用设置。
 * 不记住结果：也可能只是这一张图有问题，而被拒绝的请求很快，也不收费。
 *
 * @param notes 带图片和去掉图片时分别对模型说的话，空则不说
 */
export async function chatWithImages(
  messages: ChatMessage[],
  notes: { seen: string; unseen: string },
  send: (messages: ChatMessage[]) => Promise<LlmChatResult>,
): Promise<LlmChatResult> {
  try {
    return await send(withNote(messages, notes.seen));
  } catch (error) {
    if (!mayWorkWithoutImages(error)) throw error;
    const plain = messages.map((m): ChatMessage => (m.role === 'user' ? { role: m.role, content: m.content } : m));
    return send(withNote(plain, notes.unseen));
  }
}
