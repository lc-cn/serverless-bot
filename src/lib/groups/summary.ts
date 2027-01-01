import type { MessageEvent } from '@/types';
import type { GroupContext } from './context';

/** 群聊总结。接入点已经接好，内容还没写 */

/** 群里说的每句话，已经过了违规检查并存好，只在打开了总结时调用。返回 true 是处理了（例如“不总结我”），不再运行流程 */
export async function hearForSummary(_ctx: GroupContext<MessageEvent>): Promise<boolean> {
  return false;
}

/** 定时检查时调用。要自己占住、限时，出错不能抛出 */
export async function sendSummariesIfDue(): Promise<void> {}
