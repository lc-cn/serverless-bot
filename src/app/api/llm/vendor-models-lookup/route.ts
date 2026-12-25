import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { listVendorModels } from '@/lib/bots/list-vendor-models';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowAiRequest } from '@/lib/security/rate-limit';

const LookupSchema = z.object({
  vendorKind: z.string().trim().min(1).max(100),
  apiBaseUrl: z.url({ protocol: /^https?$/ }).max(500),
  apiKey: z.string().trim().min(1).max(1000),
});

/** 填好密钥后查询可以选的模型；密钥只用于这次查询，不保存 */
export async function POST(request: NextRequest) {
  const { error, session } = await apiRequirePermission('agents:manage');
  if (error) return error;
  const parsed = LookupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('quickStart.invalid') }, { status: 400 });
  if (!(await allowAiRequest(session!.user.id))) {
    return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  }
  try {
    return NextResponse.json({ models: await listVendorModels(parsed.data) });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: await apiMessage('quickStart.lookupFailed', { reason }) }, { status: 400 });
  }
}
