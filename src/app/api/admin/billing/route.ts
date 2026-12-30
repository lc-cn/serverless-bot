import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { billingSettingsSchema, findRemovedSoldCode, readBillingSettings, saveBillingSettings } from '@/lib/billing/billing-settings';
import { clearPlanCache } from '@/lib/billing/plan';
import { apiMessage } from '@/lib/i18n/api-message';

async function view() {
  const profilehub = (await getAuthSettings()).providers.profilehub;
  return {
    settings: await readBillingSettings(),
    profilehubReady: Boolean(profilehub.enabled && profilehub.baseUrl?.trim()),
  };
}

export async function GET() {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  return NextResponse.json(await view());
}

export async function PUT(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;

  const parsed = billingSettingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('billing.invalid') }, { status: 400 });
  const sold = await findRemovedSoldCode(await readBillingSettings(), parsed.data);
  if (sold) return NextResponse.json({ error: await apiMessage('billing.sold', { code: sold }) }, { status: 409 });
  await saveBillingSettings(parsed.data);
  clearPlanCache();
  return NextResponse.json(await view());
}
