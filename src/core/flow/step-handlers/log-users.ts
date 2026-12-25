import type { FlowAction } from '@/types';
import type { MessageEvent } from '@/types';
import type { JobContext } from '../types';
import { eventIdForLog } from '@/lib/shared/log-privacy';
import { interpolate } from '../step-template';

export async function executeLog(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    level?: 'debug' | 'info' | 'warn' | 'error';
    message: string;
  };

  const message = interpolate(config.message, context);
  const level = config.level || 'info';

  const logEntry = {
    level,
    message,
    flowId: context.flow.id,
    eventId: context.event.id,
    timestamp: Date.now(),
  };

  // 内容里常有对方说的话，运行日志只记长度；试聊时能在这一步的结果里看到全文
  console[level]('[Flow Log]', { flowId: logEntry.flowId, eventId: eventIdForLog(context.event), messageLen: message.length });

  return logEntry;
}

export async function executeGetUserInfo(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    userId?: string;
    groupId?: string;
    saveAs?: string;
  };

  const userId = config.userId ? interpolate(config.userId, context) : context.event.sender.userId;

  const groupId = config.groupId ? interpolate(config.groupId, context) : undefined;

  console.debug('[get_user_info] Fetching user detail', { inGroup: Boolean(groupId), saveAs: config.saveAs });

  let userInfo = await context.bot.getUserDetail(userId, groupId);

  if (!userInfo && !groupId && userId === context.event.sender.userId) {
    console.debug('[get_user_info] API returned null, using event sender info');
    userInfo = {
      id: context.event.sender.userId,
      name: context.event.sender.nickname || context.event.sender.userId,
      nickname: context.event.sender.nickname || context.event.sender.userId,
      role: context.event.sender.role || 'normal',
      extra: { fromEvent: true },
    };
  }

  console.debug('[get_user_info] Got user info', { found: Boolean(userInfo), keys: Object.keys(userInfo ?? {}) });

  if (config.saveAs) context.variables[config.saveAs] = userInfo;

  return userInfo;
}

export async function executeGetGroupInfo(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    groupId?: string;
    saveAs?: string;
  };

  let groupId = config.groupId ? interpolate(config.groupId, context) : undefined;

  if (!groupId && context.event.type === 'message') {
    groupId = (context.event as MessageEvent).groupId;
  }

  if (!groupId) {
    throw new Error('Group ID not found');
  }

  const groupInfo = await context.bot.getGroupDetail(groupId);

  if (config.saveAs) {
    context.variables[config.saveAs] = groupInfo;
  }

  return groupInfo;
}
