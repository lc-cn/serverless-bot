import mysql from 'mysql2/promise';
import type { DbClient } from './db-types';
import { withoutValues } from '@/lib/shared/log-privacy';
import { isBenignMigrationError } from './migration-errors';

export type MysqlPool = mysql.Pool;

export function createMysqlPool(): mysql.Pool {
  const host = process.env.MYSQL_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.MYSQL_PORT || 3306);
  const user = process.env.MYSQL_USER?.trim();
  const password = process.env.MYSQL_PASSWORD ?? '';
  const database = process.env.MYSQL_DATABASE?.trim();
  if (!user || !database) {
    throw new Error('MySQL 需配置 MYSQL_USER、MYSQL_DATABASE（可选 MYSQL_HOST/MYSQL_PASSWORD/MYSQL_PORT）');
  }
  return mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: Number(process.env.MYSQL_POOL_SIZE || 10),
    timezone: 'Z',
  });
}

/** MySQL 8 不收 LIMIT、OFFSET 后面的数字参数，把它们写进语句里。引号里的问号不是参数 */
export function inlineLimits(sql: string, args: unknown[]): { sql: string; args: unknown[] } {
  const rest: unknown[] = [];
  let i = 0;
  const text = sql.replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"|`[^`]*`|(\b(?:LIMIT|OFFSET)\s+)?\?/gi, (found: string, before?: string) => {
    if (!found.endsWith('?')) return found;
    const value = args[i++];
    if (before && Number.isSafeInteger(Number(value)) && Number(value) >= 0 && value !== null) return `${before}${Number(value)}`;
    rest.push(value);
    return found;
  });
  return { sql: text, args: [...rest, ...args.slice(i)] };
}

export class MysqlDbClient implements DbClient {
  constructor(private readonly pool: mysql.Pool) {}

  private run(sql: string, args: any[]) {
    const ready = inlineLimits(sql, args);
    return this.pool.execute(ready.sql, ready.args.map((a) => a ?? null) as any[]);
  }

  async query<T = any>(sql: string, args: any[] = []): Promise<T[]> {
    try {
      const [rows] = await this.run(sql, args);
      return rows as T[];
    } catch (e) {
      const error = withoutValues(e);
      console.error('[DB mysql] Query failed:', { sql, argCount: args.length, error });
      throw error;
    }
  }

  async queryOne<T = any>(sql: string, args: any[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, args);
    return rows[0] ?? null;
  }

  async execute(sql: string, args: any[] = []): Promise<{ changes: number }> {
    try {
      const [res] = await this.run(sql, args);
      const header = res as mysql.ResultSetHeader;
      return { changes: header.affectedRows ?? 0 };
    } catch (e) {
      const error = withoutValues(e);
      if (!isBenignMigrationError(error)) {
        console.error('[DB mysql] Execute failed:', { sql, argCount: args.length, error });
      }
      throw error;
    }
  }

  getPool(): mysql.Pool {
    return this.pool;
  }
}
