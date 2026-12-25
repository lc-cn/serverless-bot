import type { BotEvent } from '@/types';

/**
 * 运行日志里不留聊天对象的编号和聊天内容，只留能对上问题的信息：机器人、流程、类型、长度、平台的消息编号。
 */

const HIDDEN = '***';

/** 事件编号。有的平台把发送人、群或频道的编号拼在里面，换掉这一段 */
export function eventIdForLog(event: BotEvent): string {
  const { groupId, raw } = event as { groupId?: unknown; raw?: { __satori?: { channelId?: unknown } } | null };
  let id = `:${event.id}:`;
  for (const who of [raw?.__satori?.channelId, groupId, event.sender?.userId]) {
    const words = who === undefined || who === null ? '' : String(who);
    // 只换两个冒号之间完整的一段，短编号不会把别的数字打乱
    if (words) id = id.replaceAll(`:${words}:`, `:${HIDDEN}:`);
  }
  return id.slice(1, -1);
}

/** 平台接口的路径：去掉用户、群、频道的编号和交互令牌 */
export const pathForLog = (path: string): string =>
  path
    .replace(/^(\/webhooks\/[^/]+\/)[^/]+/, `$1${HIDDEN}`)
    .replace(/(\/(?:users|groups|channels|guilds|members|dms|profile|group|room|member)\/)[^/?]+/g, `$1${HIDDEN}`);

/**
 * 出错的说明。解析失败时引号里是原文，接口出错时状态码后面是对方返回的内容，都可能带着聊天内容。
 * 原文里什么都可能有，所以从第一个引号或状态码起整段去掉，不去找它在哪里结束；开头的任务和步骤名是自己起的，留下。
 */
const reasonForLog = (reason: string): string => {
  const names = /^(?:flow [\w-]+: )?(?:(?:Flow|Job|Step) (?:'[^'\n]*' )?failed: )*/.exec(reason)![0];
  const rest = reason.slice(names.length);
  const at = /\b(?:HTTP|error:) \d{3}\b|["'`]/.exec(rest);
  if (!at) return reason;
  const kept = names + rest.slice(0, at.index);
  return kept + (at[0].length > 1 ? at[0] : HIDDEN);
};

/** 流程里的错误写进日志时用；完整的说明在控制台的运行记录里 */
export function errorForLog(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined;
  if (!(error instanceof Error)) return reasonForLog(String(error));
  // 堆栈开头就是整段说明，先按原样去掉；对不上就不留堆栈，免得把说明里的行当成调用位置
  const stack = error.stack ?? '';
  const at = stack.indexOf(error.message);
  const frames = at < 0 ? '' : stack.slice(at + error.message.length);
  return `${error.name}: ${reasonForLog(error.message)}${frames}`;
}

/** 改写错误的说明，保留类型、错误码和调用位置 */
function reword(error: unknown, change: (message: string) => string): unknown {
  if (!(error instanceof Error)) return error;
  const full = error.message;
  const message = change(full);
  if (message === full) return error;
  error.message = message;
  if (error.stack) error.stack = error.stack.replace(full, () => message);
  // mysql2 在 sqlMessage 里又放了一份
  if ('sqlMessage' in error) error.sqlMessage = message;
  return error;
}

/** Upstash 出错时会把整条命令附在错误里，命令里有会话编号和聊天内容 */
export const withoutCommand = (error: unknown): unknown => reword(error, (m) => m.split(', command was:')[0]);

/** MySQL 会在错误里引用写入的值，例如 Duplicate entry '…' for key、Incorrect string value: '…' for column */
export const withoutValues = (error: unknown): unknown =>
  reword(error, (m) => m.replace(/^(Duplicate entry|[^']*\bvalue:?) '(?:[\s\S]*'(?= for (?:key|column) )|[\s\S]*'$)/, `$1 '${HIDDEN}'`));
