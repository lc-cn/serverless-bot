export type SqlDialect = 'sqlite' | 'mysql';

/** 开发和打包后，同一个进程里可能有几份这个文件，不能只靠连接数据库的那一份来设 */
let currentDialect: SqlDialect = process.env.DATABASE_ENGINE?.trim().toLowerCase() === 'mysql' ? 'mysql' : 'sqlite';

export function setSqlDialect(d: SqlDialect): void {
  currentDialect = d;
}

export function getSqlDialect(): SqlDialect {
  return currentDialect;
}

/** NOW：SQLite 用 datetime('now')，MySQL 用 UTC 毫秒时间戳函数 */
export function sqlNowExpr(): string {
  return currentDialect === 'mysql' ? 'UTC_TIMESTAMP(3)' : "datetime('now')";
}
