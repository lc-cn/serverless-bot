import { createClient, type Client } from '@libsql/client';
import { MysqlDbClient, createMysqlPool } from './db-mysql';
import { NodeSqliteDbClient, resolveNodeSqlitePath } from './db-node-sqlite';
import { ConfigCachedDb } from './config-cache';
import type { DbClient } from './db-types';
import { isConnectionError } from './connection-error';
import { ensureOwnerColumnsLibsql } from './ensure-owner-schema';
import { isBenignMigrationError } from './migration-errors';
import { setSqlDialect } from './sql-dialect';

export type { DbClient } from './db-types';

export type DatabaseEngine = 'libsql' | 'nodejs-sqlite' | 'mysql';

function inferEngine(): DatabaseEngine {
  const explicit = process.env.DATABASE_ENGINE?.trim().toLowerCase();
  if (explicit === 'mysql' || explicit === 'nodejs-sqlite' || explicit === 'libsql') {
    return explicit;
  }
  const hasSqlitePath = Boolean(process.env.SQLITE_PATH?.trim());
  const hasLibsql = Boolean(
    process.env.LIBSQL_URL?.trim() || process.env.TURSO_DATABASE_URL?.trim(),
  );
  if (hasSqlitePath && !hasLibsql) return 'nodejs-sqlite';
  return 'libsql';
}

/** 当前进程解析到的主库引擎（与 `db` 实例一致） */
export function getDatabaseEngine(): DatabaseEngine {
  return inferEngine();
}

function isFileSqlUrl(url: string): boolean {
  return /^file:/i.test(url.trim());
}

/**
 * 合并 Vercel Turso 默认名 `TURSO_*` 与通用 `LIBSQL_*`。
 * 优先级：与 Vercel 集成一致，`TURSO_DATABASE_URL` > `LIBSQL_URL`；Token 两组互为后备。
 */
function pickLibsqlFromEnv(): {
  url: string;
  authToken: string | undefined;
  isFile: boolean;
  binding: 'libsql' | 'turso';
} | null {
  const libsqlUrl = process.env.LIBSQL_URL?.trim();
  const libsqlToken = process.env.LIBSQL_AUTH_TOKEN?.trim();
  const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
  const tursoToken = process.env.TURSO_AUTH_TOKEN?.trim();

  if (tursoUrl) {
    const isFile = isFileSqlUrl(tursoUrl);
    const authToken = tursoToken || libsqlToken || undefined;
    if (!isFile && !authToken) {
      console.warn(
        '[DB] 已设置 TURSO_DATABASE_URL 但未找到 TURSO_AUTH_TOKEN 或 LIBSQL_AUTH_TOKEN，跳过连接。',
      );
      return null;
    }
    return { url: tursoUrl, authToken, isFile, binding: 'turso' };
  }

  if (libsqlUrl) {
    const isFile = isFileSqlUrl(libsqlUrl);
    const authToken = libsqlToken || tursoToken || undefined;
    if (!isFile && !authToken) {
      console.warn(
        '[DB] 已设置 LIBSQL_URL（远端）但未找到 LIBSQL_AUTH_TOKEN 或 TURSO_AUTH_TOKEN，跳过连接。',
      );
      return null;
    }
    return { url: libsqlUrl, authToken, isFile, binding: 'libsql' };
  }

  return null;
}

export function resolvePrimarySqlConfig(): {
  url: string;
  authToken: string | undefined;
  isFile: boolean;
} | null {
  const picked = pickLibsqlFromEnv();
  if (!picked) return null;
  const { url, authToken, isFile } = picked;
  return { url, authToken, isFile };
}

export function isRelationalDatabaseConfigured(): boolean {
  const engine = inferEngine();
  if (engine === 'mysql') {
    return Boolean(process.env.MYSQL_USER?.trim() && process.env.MYSQL_DATABASE?.trim());
  }
  if (engine === 'nodejs-sqlite') {
    return Boolean(resolveNodeSqlitePath());
  }
  return resolvePrimarySqlConfig() != null;
}

/** 只读的语句重做一次没有影响；写入可能已经生效，不能重做 */
const isRead = (sql: string) => /^\s*(SELECT|PRAGMA)\b/i.test(sql);
const RETRY_AFTER_MS = 200;

/** 自带的 fetch 要等 5 分钟才放弃；连接卡住时，同时进行的请求数很快占满，后面的都得等 */
const fetchInTime = (request: Request) => fetch(request, { signal: AbortSignal.timeout(60_000) });

class LibsqlDbClient implements DbClient {
  private client: Client | null = null;

  private async getClient(): Promise<Client | null> {
    if (this.client) return this.client;

    const cfg = resolvePrimarySqlConfig();
    if (!cfg) {
      console.warn(
        '[DB] 未配置可用 libSQL 连接（请设置 TURSO_DATABASE_URL 或 LIBSQL_URL，远端须带对应 Token）— 主库未连接。',
      );
      return null;
    }

    try {
      const c = cfg.isFile
        ? createClient({ url: cfg.url, authToken: cfg.authToken })
        : createClient({ url: cfg.url, authToken: cfg.authToken!, fetch: fetchInTime });
      this.client = c;
      await ensureOwnerColumnsLibsql(this);
      return this.client;
    } catch (error) {
      console.error('[DB] Failed to create libSQL client or owner schema:', error);
      this.client = null;
      return null;
    }
  }

  connected(): boolean {
    return this.client !== null;
  }

  async query<T = any>(sql: string, args: any[] = []): Promise<T[]> {
    const client = await this.getClient();
    if (!client) return [];

    const run = () => client.execute({ sql, args: args.map((a) => a ?? null) });
    try {
      const result = await run().catch(async (error) => {
        if (!isRead(sql) || !isConnectionError(error)) throw error;
        // 远端数据库偶尔断一下，马上再读就好
        console.warn('[DB] 连接断开，再读一次', (error as Error).message);
        await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
        return run();
      });
      return (result.rows || []) as T[];
    } catch (error) {
      // 不记录参数值：保存机器人等操作的参数里含 token 和密钥
      console.error('[DB] Query failed:', { sql, argCount: args.length, error });
      throw error;
    }
  }

  async queryOne<T = any>(sql: string, args: any[] = []): Promise<T | null> {
    const results = await this.query<T>(sql, args);
    return results[0] || null;
  }

  async execute(sql: string, args: any[] = []): Promise<{ changes: number }> {
    const client = await this.getClient();
    if (!client) return { changes: 0 };

    try {
      const result = await client.execute({
        sql,
        args: args.map((a) => a ?? null),
      });
      return { changes: result.rowsAffected };
    } catch (error) {
      if (!isBenignMigrationError(error)) {
        console.error('[DB] Execute failed:', { sql, argCount: args.length, error });
      }
      throw error;
    }
  }
}

function createDbClient(): DbClient {
  const engine = inferEngine();

  if (engine === 'mysql') {
    setSqlDialect('mysql');
    return new MysqlDbClient(createMysqlPool());
  }

  if (engine === 'nodejs-sqlite') {
    setSqlDialect('sqlite');
    const path = resolveNodeSqlitePath();
    if (!path) {
      throw new Error(
        'DATABASE_ENGINE=nodejs-sqlite 或仅配置了 SQLITE_PATH 但未设置有效路径。请设置 SQLITE_PATH（如 file:./data.db）'
      );
    }
    return new NodeSqliteDbClient(path);
  }

  setSqlDialect('sqlite');
  return new LibsqlDbClient();
}

declare global {
  var dbClient: DbClient | undefined;
}

/** 常驻的单个进程里记住设置；多实例部署时各自改各自的，不能记 */
const withCache = (client: DbClient): DbClient => (process.env.LONG_RUNNING === '1' ? new ConfigCachedDb(client) : client);

export const db: DbClient = globalThis.dbClient ?? (globalThis.dbClient = withCache(createDbClient()));
