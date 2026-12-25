import type { ReplyButton } from '@/lib/bots/reply-extras';
import { API_WIRE_VERSION, errorText } from '@/lib/http/api-wire-error';
import { parseSandboxSseBlock, SANDBOX_SSE_EVENTS } from '@/lib/sandbox/sandbox-chat-wire';

export type SandboxReply = {
  outbound: { at: number; text: string; image?: string; buttons?: ReplyButton[]; /** 发给主人的提醒，不是给对方的 */ notice?: boolean }[];
  /** 匹配到但运行出错的流程返回的原因 */
  errors: string[];
  /** 有没有流程匹配这条消息 */
  matched: boolean;
  /** 处理了这条消息的流程 */
  flowIds: string[];
};

export type SandboxTexts = { networkError: string; unknownError: string };

type FlowResult = { flowId: string; matched: boolean; error?: string };

/** 在浏览器里试运行一条消息；失败时抛出可以直接显示的原因 */
export async function runSandboxMessage(
  content: string,
  botId: string | undefined,
  texts: SandboxTexts,
  inGroup = false,
): Promise<SandboxReply> {
  const response = await fetch('/api/chat/sandbox', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      schemaVersion: API_WIRE_VERSION,
      message: { type: 'text', content },
      meta: { clientRequestId: crypto.randomUUID(), ...(botId ? { botId } : {}), ...(inGroup ? { inGroup } : {}) },
    }),
  }).catch(() => {
    throw new Error(texts.networkError);
  });
  if (!response.ok) {
    throw new Error(errorText(await response.json().catch(() => null), `HTTP ${response.status}`));
  }

  const body = await response.text().catch(() => {
    throw new Error(texts.networkError);
  });
  for (const block of body.split('\n\n')) {
    const { event, payload } = parseSandboxSseBlock(block);
    if (!payload) continue;
    if (event === SANDBOX_SSE_EVENTS.ERROR) {
      throw new Error(typeof payload.message === 'string' ? payload.message : texts.unknownError);
    }
    if (event === SANDBOX_SSE_EVENTS.RESULT) {
      const flows = (payload.flowResults ?? []) as FlowResult[];
      return {
        outbound: (payload.outbound ?? []) as SandboxReply['outbound'],
        matched: flows.some((f) => f.matched),
        flowIds: flows.flatMap((f) => (f.matched ? [f.flowId] : [])),
        errors: flows.flatMap((f) => (f.matched && f.error ? [f.error] : [])),
      };
    }
  }
  throw new Error(texts.unknownError);
}
