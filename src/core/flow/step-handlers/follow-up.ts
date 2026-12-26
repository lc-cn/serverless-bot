import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { dueAfter, type Unit } from '@/lib/follow-ups/due';
import { hasSaidMore, planFlow } from '@/lib/follow-ups/store';
import type { FlowAction, MessageEvent } from '@/types';
import type { JobContext } from '../types';

/** 过一段时间再接着走画布里后面的步骤。只在私聊里 */
export async function executeFollowUp(action: FlowAction, context: JobContext): Promise<unknown> {
  const { canvasId, node, amount, unit, keeps, timeZone, values: names } = action.config as {
    canvasId: string;
    node: string;
    amount: number;
    unit: Unit;
    keeps: boolean;
    timeZone: string;
    /** 流程里记下的内容：名称和它的变量 */
    values: Record<string, string>;
  };
  const { event, variables } = context;
  if (event.platform === 'sandbox') return { type: 'follow_up' };
  const peerId = event.type === 'message' ? resolveChatMemoryPeer(event)?.peerType === 'contact' && event.sender.userId : event.type === 'notice' && !event.groupId && event.sender.userId;
  if (!peerId) throw new Error('follow_up only works in private chats');
  // 前面的 AI 答得慢，这时他已经又说了别的
  if (!keeps && event.type === 'message' && (await hasSaidMore(event.platform, event.botId, peerId, event.messageId || event.id))) return { type: 'follow_up' };
  const values = Object.fromEntries(Object.entries(names).flatMap(([name, variable]) => (variables[variable] ? [[name, String(variables[variable]).slice(0, 2000)]] : [])));
  const said = event.type === 'message' ? messageTextFromMessageEvent(event as MessageEvent).slice(0, 4000) : '';
  await planFlow({ botId: event.botId, peerId, canvasId, node, state: { said, name: event.sender.nickname ?? '', values }, dueAt: dueAfter(amount, unit, timeZone), keeps });
  return { type: 'follow_up' };
}
