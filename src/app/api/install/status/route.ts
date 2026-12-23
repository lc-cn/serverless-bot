import { NextResponse } from 'next/server';
import { db, isRelationalDatabaseConfigured } from '@/lib/data-layer';
import { getLatestAppliedMigration } from '@/lib/database/sql-migrate';
import { getInstallPhase } from '@/lib/install/install-state';

/** 安装状态。无需登录，所以不返回配置细节 */
export async function GET() {
  const phase = await getInstallPhase();
  const lastAppliedMigration = isRelationalDatabaseConfigured()
    ? await getLatestAppliedMigration(db).catch(() => null)
    : null;
  return NextResponse.json({ phase, lastAppliedMigration });
}
