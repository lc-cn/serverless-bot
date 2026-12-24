import { connection } from 'next/server';
import { localizedRedirect } from '@/i18n/server-redirect';
import { EMBEDDED_SQLITE_MIGRATIONS } from '@/generated/embedded-files';
import type { InstallPhase } from '@/types';
import { db, isRelationalDatabaseConfigured } from '../data-layer';
import { initializeRBAC } from '../persistence/data';
import { getSqlDialect } from '../database/sql-dialect';
import { getLatestAppliedMigration } from '../database/sql-migrate';

/** 不查询 `roles` 本体，避免空库时 sqlite 报 no such table 并刷 error 日志 */
async function hasRolesTable(): Promise<boolean> {
  if (getSqlDialect() === 'mysql') {
    const row = await db.queryOne<{ n: number }>(
      `SELECT COUNT(*) as n FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_name = 'roles'`,
      [],
    );
    return Number((row as { n?: number })?.n ?? 0) > 0;
  }
  const row = await db.queryOne<{ n: number }>(
    `SELECT COUNT(*) as n FROM sqlite_master WHERE type = 'table' AND name = 'roles'`,
    [],
  );
  return Number((row as { n?: number })?.n ?? 0) > 0;
}

/**
 * 随程序发布的 `migrations/*.sql` 是否尚未写入 `schema_migrations`。
 * MySQL 部署走独立 SQL，此处不判断。
 */
async function hasPendingMigrations(): Promise<boolean> {
  if (getSqlDialect() === 'mysql') {
    return false;
  }
  try {
    const files = Object.keys(EMBEDDED_SQLITE_MIGRATIONS).sort((a, b) => a.localeCompare(b));
    if (files.length === 0) return false;
    const lastApplied = await getLatestAppliedMigration(db);
    if (!lastApplied) return true;
    const newest = files[files.length - 1];
    return newest.localeCompare(lastApplied) > 0;
  } catch {
    return false;
  }
}

/**
 * 安装状态：
 * - `no_database`：未配置主库
 * - `needs_install`：已连库但未完成首次建表 / RBAC（空库、缺表、无角色）
 * - `needs_upgrade`：业务已初始化，仅尚有未应用的 `migrations/*.sql`
 * - `installed`：就绪
 */
export async function getInstallPhase(): Promise<InstallPhase> {
  if (!isRelationalDatabaseConfigured()) {
    return 'no_database';
  }
  try {
    if (!(await hasRolesTable())) {
      return 'needs_install';
    }
    const row = await db.queryOne<{ n: number }>('SELECT COUNT(*) as n FROM roles', []);
    const n = Number((row as { n?: number })?.n ?? 0);
    if (n === 0) {
      return 'needs_install';
    }
    if (await hasPendingMigrations()) {
      return 'needs_upgrade';
    }
    return 'installed';
  } catch {
    return 'needs_install';
  }
}

let installedSeen = false;

/**
 * 页面入口调用：未安装或待升级时跳到对应向导。确认就绪后不再查库。
 * 新迁移只会随新版本发布，而新版本总是新进程，所以「已就绪」在进程内不会失效。
 */
export async function requireInstalled(): Promise<void> {
  // 构建时没有数据库：不加这一句，页面会被预渲染成跳转到 /install
  await connection();
  if (installedSeen) return;
  const phase = await getInstallPhase();
  if (phase === 'installed') {
    // 新版本可能增加了内置角色，不等到下次有人登录才写入
    await initializeRBAC().catch((e) => console.warn('[install] 更新内置角色失败', e));
    installedSeen = true;
    return;
  }
  await localizedRedirect(phase === 'needs_upgrade' ? '/upgrade' : '/install');
}
