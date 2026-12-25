import { resolveChatMemoryPeer, messageTextFromMessageEvent } from '@/lib/chat/chat-memory-peer';
import { beginAsking, type AskItem } from '@/lib/customers/ask';
import { eventWithAnswers, rememberAsking } from '@/lib/customers/asking';
import { getProfile } from '@/lib/customers/profile';
import type { FlowAction, MessageEvent } from '@/types';
import type { JobContext } from '../types';

/** 问第一项资料，后面的等对方回答了再接着问。要问的都已经知道时直接往下走，saveAs 记下是不是这样 */
export async function executeAskCustomer(action: FlowAction, context: JobContext): Promise<unknown> {
  const { canvasId, node, items, saveAs } = action.config as { canvasId: string; node: string; items: AskItem[]; saveAs: string };
  const { event } = context;
  if (event.type !== 'message' || event.subType !== 'private') throw new Error('ask_customer only works in private chats');
  const peer = event.platform === 'sandbox' ? null : resolveChatMemoryPeer(event);
  const known = peer ? await getProfile(peer.botId, peer.peerId).catch(() => null) : null;
  const asking = beginAsking(items, known?.fields ?? [], messageTextFromMessageEvent(event as MessageEvent));
  context.variables[saveAs] = asking.left.length === 0;
  if (!asking.left.length) {
    context.event = eventWithAnswers(event, asking);
    // 什么也没发，后面没有要做的就交给平时的回答
    return { type: 'known_customer' };
  }
  const sendResult = await context.bot.reply(event, [{ type: 'text', data: { text: asking.left[0].question } }]);
  if (!sendResult.success) throw new Error(sendResult.error || 'ask_customer failed');
  await rememberAsking(event, { canvasId, node, asking });
  return { type: 'ask_customer', sendResult, waiting: { node, asking } };
}
