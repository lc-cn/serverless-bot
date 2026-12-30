import { NextResponse } from 'next/server';
import { apiMessage } from '@/lib/i18n/api-message';
import { OrderError } from './admin';

/** 管理员操作订单：能说明原因的返回原因，其他错误照常抛出 */
export async function orderResponse(work: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json({ order: await work() });
  } catch (e) {
    if (!(e instanceof OrderError)) throw e;
    return NextResponse.json({ error: await apiMessage(`billing.${e.code}`) }, { status: e.code === 'notFound' ? 404 : 400 });
  }
}
