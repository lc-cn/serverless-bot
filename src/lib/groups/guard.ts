import type { MessageEvent } from '@/types';
import type { CleanupSettings } from './cleanup-settings';
import type { GroupContext } from './context';

/** 清理违规。接入点已经接好，规则还没写 */

/** 只凭这条消息本身就看得出违规。长连接消息太多要丢掉一些时，命中的不丢。要快，不能查库 */
export function breaksRules(_event: MessageEvent, _cleanup: CleanupSettings): boolean {
  return false;
}

/**
 * 群成员说的每句话、改的每条消息都先到这里，只在打开了清理违规时调用。
 * 返回 true 是已经处罚，这条消息不存、不回答；试运行、查不到身份时只记录，返回 false。
 * 同一条消息可能来两次，处罚前先用 claimAction 占住；第二次来时结果要和第一次一样。
 */
export async function guardMessage(_ctx: GroupContext<MessageEvent>): Promise<boolean> {
  return false;
}
