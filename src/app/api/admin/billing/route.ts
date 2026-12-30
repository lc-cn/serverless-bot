import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { billingSettingsSchema, findRemovedSoldCode, readBillingSettings, saveBillingSettings } from '@/lib/billing/billing-settings';
import { getChannelSync, resetChannelSync } from '@/lib/billing/orders/reconcile';
import { clearPlanCache } from '@/lib/billing/plan';
import { apiMessage } from '@/lib/i18n/api-message';
import { getPublicAppUrl } from '@/lib/runtime/public-url';

/** 令牌只告诉页面有没有填。通知地址要给管理员复制，单独返回 */
async function view() {
  const [settings, auth, sync] = await Promise.all([readBillingSettings(), getAuthSettings(), getChannelSync('afdian')]);
  const { profilehub } = auth.providers;
  const { token, noticeKey, ...afdian } = settings.channels.afdian;
  return {
    settings: { ...settings, channels: { afdian } },
    afdian: {
      hasToken: Boolean(token),
      noticeUrl: noticeKey ? `${getPublicAppUrl()}/api/billing/notify/afdian?key=${noticeKey}` : null,
      sync: sync && { at: sync.at, ok: sync.ok },
    },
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
  const fail = async (key: string, status: number, values = {}) =>
    NextResponse.json({ error: await apiMessage(`billing.${key}`, values) }, { status });

  const parsed = billingSettingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail('invalid', 400);
  const next = parsed.data;
  const current = await readBillingSettings();
  const sold = await findRemovedSoldCode(current, next);
  if (sold) return fail('sold', 409, { code: sold });

  const saved = current.channels.afdian;
  const { afdian } = next.channels;
  // 令牌留空表示不修改。换了账号要重新填，清空账号时一起清掉
  if (afdian.userId === saved.userId) afdian.token ||= saved.token;
  afdian.noticeKey = afdian.userId ? saved.noticeKey : '';
  if (afdian.userId && !afdian.token) return fail('channelMissing', 400);
  // 先清掉旧账号的位置，再换账号
  if (afdian.userId !== saved.userId) await resetChannelSync('afdian');
  await saveBillingSettings(next);
  clearPlanCache();
  return NextResponse.json(await view());
}
