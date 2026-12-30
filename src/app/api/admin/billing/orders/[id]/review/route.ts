import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { resolveReview } from '@/lib/billing/orders/admin';
import { orderResponse } from '@/lib/billing/orders/admin-response';
import { apiMessage } from '@/lib/i18n/api-message';

const reviewSchema = z.object({
  /** 给谁开通；留空表示不开通 */
  email: z.string().trim().max(320),
  months: z.number().int().min(1).max(1200),
  reason: z.string().trim().min(1).max(500),
});

/** 处理对不上买家或金额的付款 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  const { id } = await params;
  return orderResponse(() => resolveReview(id, parsed.data, session!.user.id));
}
