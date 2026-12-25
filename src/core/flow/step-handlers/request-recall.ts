import type { FlowAction } from '@/types';
import type { MessageEvent, RequestEvent } from '@/types';
import type { JobContext } from '../types';
import { interpolate } from '../step-template';

export async function executeHandleRequest(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    approve: boolean;
    remark?: string;
    reason?: string;
    /** 没办成时算出错 */
    strict?: boolean;
  };

  if (context.event.type !== 'request') {
    throw new Error('Can only handle request events');
  }

  const reqEvent = context.event as RequestEvent;
  let success = false;

  if (reqEvent.subType === 'friend') {
    const remark = config.remark ? interpolate(config.remark, context) : undefined;
    success = await context.bot.handleFriendRequest(reqEvent.flag, config.approve, remark);
  } else if (reqEvent.subType === 'group_invite' || reqEvent.subType === 'group_join') {
    const reason = config.reason ? interpolate(config.reason, context) : undefined;
    success = await context.bot.handleGroupRequest(reqEvent.flag, config.approve, reason);
  }

  if (config.strict && !success) throw new Error('handle_request failed: the bot may not be an admin of this group');
  return { type: 'handle_request', success, approved: config.approve };
}

/** 把刚才说话的人禁言一段时间，或移出群；没办成时算出错 */
export async function executeModerateMember(action: FlowAction, { bot, event }: JobContext): Promise<unknown> {
  const { remove, minutes } = action.config as { remove: boolean; minutes: number };
  if (event.type !== 'message' || !event.groupId) throw new Error('Can only moderate members of a group');
  const { userId } = event.sender;
  const success = remove ? await bot.removeMember(event.groupId, userId) : await bot.muteMember(event.groupId, userId, minutes * 60);
  if (!success) throw new Error('moderate_member failed: the bot may not be an admin of this group');
  return { type: 'moderate_member', success };
}

export async function executeRecallMessage(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    messageId?: string;
    strict?: boolean;
  };

  let messageId = config.messageId ? interpolate(config.messageId, context) : undefined;

  if (!messageId && context.event.type === 'message') {
    messageId = (context.event as MessageEvent).messageId;
  }

  if (!messageId) {
    throw new Error('Message ID not found');
  }

  const success = await context.bot.recallMessage(messageId, context.event);
  if (config.strict && !success) throw new Error('recall_message failed: the bot may not be an admin of this group');

  return { type: 'recall_message', success, messageId };
}
