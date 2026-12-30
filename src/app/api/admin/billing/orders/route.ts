import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { giftPlan, listOrders } from '@/lib/billing/orders/admin';
import { orderResponse } from '@/lib/billing/orders/admin-response';
import { ORDER_STATUSES } from '@/lib/billing/orders/store';
import { apiMessage } from '@/lib/i18n/api-message';

const querySchema = z.object({
  q: z.string().max(200).default(''),
  status: z.enum(ORDER_STATUSES).optional(),
  page: z.coerce.number().int().min(0).max(10_000).default(0),
});

export async function GET(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  return NextResponse.json(await listOrders(parsed.data));
}

const giftSchema = z.object({
  email: z.string().trim().min(1).max(320),
  planCode: z.string().min(1).max(120),
  months: z.number().int().min(1).max(36),
  reason: z.string().trim().min(1).max(500),
  requestId: z.string().min(16).max(64),
});

/** 赠送时长 */
export async function POST(req: NextRequest) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = giftSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  return orderResponse(() => giftPlan(parsed.data, session!.user.id));
}
