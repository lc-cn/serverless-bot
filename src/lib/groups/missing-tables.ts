/** 刚升级、还没执行数据库迁移时没有群管理的表：记住一会儿，不要每条群消息都去碰一次 */

const RETRY_MS = 60_000;
let until = 0;

export const tablesMissing = () => Date.now() < until;

/** 是因为没有表才出错的 */
export const isMissingTable = (error: unknown) => /no such table|doesn't exist|ER_NO_SUCH_TABLE/i.test(String(error));

/** 是因为没有表才出错的，返回 true */
export function noteMissing(error: unknown): boolean {
  if (!isMissingTable(error)) return false;
  if (!until) console.warn('[groups] tables are missing, run the database upgrade');
  until = Date.now() + RETRY_MS;
  return true;
}
