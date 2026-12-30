import { NextRequest, NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { getSubjects } from '@/lib/billing/orders/buyer';
import { buyerStatus, getOwnOrder } from '@/lib/billing/orders/store';
import { getPlanExpiresAt } from '@/lib/billing/plan';
import { apiMessage } from '@/lib/i18n/api-message';

/** 付款页打开期间轮询，只返回状态 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error, session } = await apiRequireAuth();
  if (error) return error;
  const userId = session!.user.id;
  const order = await getOwnOrder((await params).id, userId, await getSubjects(userId));
  if (!order) return NextResponse.json({ error: await apiMessage('billing.notFound') }, { status: 404 });
  return NextResponse.json(
    { status: buyerStatus(order), months: order.months, expiresAt: order.status === 'paid' ? await getPlanExpiresAt(userId) : null },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
