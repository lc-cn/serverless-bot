/** 各平台说没发成时，分清是哪一种。群发和定时消息共用 */

const LIMITED = /too many requests|rate limit|retry after|"retry_after"|freq(?:uency)? (?:out of )?limit|send too fast|\b429\b|\b(?:40034100|11232|45009|130101)\b/i;
/** LINE 这个月的条数用完了，也用 429 表示，等多久都没用 */
const USED_UP = /monthly limit/i;
/** 只和这个收件人有关的失败 */
const BLOCKED =
  /blocked by the user|user is deactivated|chat not found|bot was kicked|not a member|can't initiate|not enough rights|have no rights|write_forbidden|was deleted|was upgraded|missing (permissions|access)|unknown channel|chat window closed|login expired|\b(40054013|40054004)\b/i;
/** 没等到平台的回应，或平台那边处理到一半出错，可能已经送到。503 是没有接这个请求 */
const NO_ANSWER = /timeout|timed out|aborted|fetch failed|socket|ECONNRESET|terminated|(?:error: |status |HTTP )5(?!03)\d\d\b|no message id|internal server error|bad gateway/i;

/** limited 过一会儿能再发；usedUp 这个月都发不了；blocked 被拉黑、移出群或没有权限；unknown 说不准有没有送到；failed 确定没发出去 */
export type SendTrouble = 'limited' | 'usedUp' | 'blocked' | 'unknown' | 'failed';

export function troubleOf(error: string): SendTrouble {
  if (USED_UP.test(error)) return 'usedUp';
  if (LIMITED.test(error)) return 'limited';
  if (BLOCKED.test(error)) return 'blocked';
  return NO_ANSWER.test(error) ? 'unknown' : 'failed';
}

/** 平台说发了却没给编号。等多久都不会有说法，再发多半也一样，直接换别的办法告诉他 */
export const noReceipt = (error: string): boolean => /no message id/.test(error);

/** 平台要求等多久，单位毫秒；没说时等一分钟，最多一小时 */
export function waitOf(error: string): number {
  const seconds = Number(/(?:retry after |"retry_after":\s*)(\d+(?:\.\d+)?)/i.exec(error)?.[1] ?? 60);
  return Math.ceil(Math.min(Math.max(seconds, 1), 3600) * 1000);
}
