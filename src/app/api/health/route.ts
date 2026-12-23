import { NextResponse } from 'next/server';
import { db } from '@/lib/data-layer';

export const dynamic = 'force-dynamic';

/** 供部署脚本和监控使用：程序在运行，并且真的能查询主库。库是否已建表看 `/api/install/status` */
export async function GET() {
  try {
    // 连不上时数据层可能返回空结果而不抛错，所以要核对查到的值
    const row = await db.queryOne<{ ok: number }>('SELECT 1 AS ok', []);
    if (Number(row?.ok) === 1) return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[health] 主库查询失败', error);
  }
  return NextResponse.json({ ok: false }, { status: 503 });
}
