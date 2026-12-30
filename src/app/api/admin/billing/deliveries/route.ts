import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { dropReport, listFailedReports, retryReport } from '@/lib/billing/reports';
import { apiMessage } from '@/lib/i18n/api-message';

const bodySchema = z.object({ id: z.string().min(1).max(191), action: z.enum(['retry', 'drop']) });

/** 重新发送一条没有成功的上报，或者不再发送 */
export async function POST(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  const { id, action } = parsed.data ?? {};
  if (!id || !(await (action === 'drop' ? dropReport : retryReport)(id))) {
    return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  }
  return NextResponse.json({ failed: await listFailedReports() });
}
