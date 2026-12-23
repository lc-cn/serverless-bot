import { NextResponse } from 'next/server';
import { isDatabaseReachable } from '@/lib/database/reachable';

export const dynamic = 'force-dynamic';

/** 供部署脚本和监控使用：程序在运行，并且真的能查询主库。库是否已建表看 `/api/install/status` */
export async function GET() {
  const ok = await isDatabaseReachable();
  return NextResponse.json({ ok }, { status: ok ? 200 : 503 });
}
