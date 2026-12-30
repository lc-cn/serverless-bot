import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ONEAD_CLICK_COOKIE } from '@/lib/affiliate/postback';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { createOrder } from '@/lib/billing/orders/checkout';
import { apiMessage } from '@/lib/i18n/api-message';
import { hasPermission } from '@/lib/persistence';
import { allowCheckout } from '@/lib/security/rate-limit';

const bodySchema = z.object({ sku: z.string().min(1).max(120) });

/** 下单。只收规格代码，价格以服务器上的为准 */
export async function POST(req: NextRequest) {
  const { error, session } = await apiRequireAuth();
  if (error) return error;
  const fail = async (key: string, status: number) => NextResponse.json({ error: await apiMessage(`billing.${key}`) }, { status });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail('badInput', 400);
  const { user } = session!;
  if (!(await allowCheckout(user.id))) return fail('tooManyOrders', 429);

  const click = req.cookies.get(ONEAD_CLICK_COOKIE)?.value.trim() ?? '';
  const result = await createOrder({
    userId: user.id,
    skuCode: parsed.data.sku,
    isAdmin: hasPermission(user.permissions ?? [], ['system:platform_settings']),
    affiliateClickId: click.length >= 8 && click.length <= 128 ? click : null,
  });
  if ('error' in result) return fail(result.error, 400);
  return NextResponse.json({ id: result.order.id });
}
