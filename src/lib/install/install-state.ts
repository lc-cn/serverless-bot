import { db } from '../data-layer';
import { initializeRBAC } from '@/lib/persistence/data';
import { getLatestAppliedMigration, runSqliteMigrations } from '../database/sql-migrate';

export { getInstallPhase } from './install-phase';

export type BootstrapInstallResult = {
  ok: boolean;
  files: string[];
  statements: number;
  errors: string[];
  message: string;
  /** 主库 `schema_migrations` 中最新一条（迁移成功后） */
  lastAppliedMigration?: string | null;
  appliedThisRun?: string[];
};

/**
 * 执行迁移 + RBAC 初始化（与 SQLite / libSQL 方言一致）。
 */
export async function bootstrapDatabaseSchema(): Promise<BootstrapInstallResult> {
  const { files, statements, errors, appliedThisRun } = await runSqliteMigrations(db);
  if (errors.length > 0) {
    return {
      ok: false,
      files,
      statements,
      errors,
      message: '迁移未全部成功，请根据错误信息修复后重试',
      appliedThisRun,
      lastAppliedMigration: await getLatestAppliedMigration(db),
    };
  }
  try {
    await initializeRBAC();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      files,
      statements,
      errors: [msg],
      message: 'RBAC 初始化失败',
      appliedThisRun,
      lastAppliedMigration: await getLatestAppliedMigration(db),
    };
  }
  const lastAppliedMigration = await getLatestAppliedMigration(db);
  const newMsg =
    appliedThisRun.length > 0
      ? `新应用迁移: ${appliedThisRun.join(', ')}；库内最新版本: ${lastAppliedMigration ?? '—'}；并完成 RBAC 初始化`
      : `无需新迁移（已处于 ${lastAppliedMigration ?? '—'}）；并完成 RBAC 检查`;
  return {
    ok: true,
    files,
    statements,
    errors: [],
    message: newMsg,
    lastAppliedMigration,
    appliedThisRun,
  };
}
