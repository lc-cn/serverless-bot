import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { listFailedReports, retryReport } from '@/lib/billing/reports';
import { apiMessage } from '@/lib/i18n/api-message';

const bodySchema = z.object({ id: z.string().min(1).max(191) });

/** 重新发送一条没有成功的上报 */
export async function POST(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !(await retryReport(parsed.data.id))) {
    return NextResponse.json({ error: await apiMessage('billing.badInput') }, { status: 400 });
  }
  return NextResponse.json({ failed: await listFailedReports() });
}
