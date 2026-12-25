import { resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { addTag, getProfile, saveProfile } from '@/lib/customers/profile';
import type { FlowAction } from '@/types';
import type { JobContext } from '../types';

/** 私聊里的这位客人：加标签、去掉标签，或看他有没有这个标签（结果记在 saveAs 里） */
export async function executeCustomerTag(action: FlowAction, context: JobContext): Promise<unknown> {
  const { op, tag, saveAs } = action.config as { op: 'add' | 'remove' | 'has'; tag: string; saveAs?: string };
  const { event, variables } = context;
  const inPrivate = event.type === 'message' ? resolveChatMemoryPeer(event)?.peerType === 'contact' : event.type === 'notice' && !event.groupId;
  const peerId = event.platform === 'sandbox' || !inPrivate ? '' : event.sender.userId;
  if (op === 'has') {
    const { tags } = peerId ? await getProfile(event.botId, peerId) : { tags: [] };
    if (saveAs) variables[saveAs] = tags.some((x) => x.toLowerCase() === tag.toLowerCase());
    return { type: 'customer_tag_check' };
  }
  if (peerId && op === 'remove') await saveProfile(event.botId, peerId, { removeTag: tag });
  if (peerId && op === 'add' && !(await addTag(event.botId, peerId, tag))) throw new Error('too many tags for this customer');
  return { type: 'customer_tag' };
}
