import { db } from '@/lib/data-layer';

/** 真的能查询主库。连不上时数据层可能返回空结果而不抛错，所以要核对查到的值 */
export async function isDatabaseReachable(): Promise<boolean> {
  try {
    const row = await db.queryOne<{ ok: number }>('SELECT 1 AS ok', []);
    return Number(row?.ok) === 1;
  } catch (error) {
    console.error('[database] 主库查询失败', error);
    return false;
  }
}
