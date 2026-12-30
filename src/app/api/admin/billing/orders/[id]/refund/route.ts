import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { markRefunded } from '@/lib/billing/orders/admin';
import { orderResponse } from '@/lib/billing/orders/admin-response';
import { apiMessage } from '@/lib/i18n/api-message';

const refundSchema = z.object({
  cents: z.number().int().min(0).max(100_000_000),
  keepMonths: z.number().int().min(0).max(36),
  reason: z.string().trim().min(1).max(500),
});

/** 登记已经在渠道后台完成的退款，收回权益 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = refundSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  const { id } = await params;
  return orderResponse(() => markRefunded(id, parsed.data, session!.user.id));
}
