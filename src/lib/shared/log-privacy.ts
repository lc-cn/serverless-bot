import type { BotEvent } from '@/types';

/**
 * 运行日志里不留聊天对象的编号和聊天内容，只留能对上问题的信息：机器人、流程、类型、长度、平台的消息编号。
 */

const HIDDEN = '***';

/** 事件编号。有的平台把发送人或群的编号拼在里面，换掉这一段 */
export function eventIdForLog(event: BotEvent): string {
  const { groupId } = event as { groupId?: unknown };
  let id = String(event.id);
  for (const who of [event.sender?.userId, groupId]) {
    const words = who === undefined || who === null ? '' : String(who);
    // 只换完整的一段，短编号不会把别的数字打乱
    if (words) id = id.split(':').map((part) => (part === words ? HIDDEN : part)).join(':');
  }
  return id;
}

/** 平台接口的路径：去掉用户、群、频道的编号和交互令牌 */
export const pathForLog = (path: string): string =>
  path
    .replace(/^(\/webhooks\/[^/]+\/)[^/]+/, `$1${HIDDEN}`)
    .replace(/(\/(?:users|groups|channels|guilds|members|dms)\/)[^/?]+/g, `$1${HIDDEN}`);

/** Upstash 出错时会把整条命令附在错误里，命令里有会话编号和聊天内容 */
export function withoutCommand(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const at = error.message.indexOf(', command was:');
  if (at < 0) return error;
  const full = error.message;
  error.message = full.slice(0, at);
  if (error.stack) error.stack = error.stack.replace(full, () => error.message);
  return error;
}
