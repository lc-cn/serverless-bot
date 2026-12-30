import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { billingSettingsSchema, findRemovedSoldCode, readBillingSettings, saveBillingSettings } from '@/lib/billing/billing-settings';
import { listFailedReports, reportsReady } from '@/lib/billing/reports';
import { getChannelSync } from '@/lib/billing/orders/reconcile';
import { clearPlanCache } from '@/lib/billing/plan';
import { apiMessage } from '@/lib/i18n/api-message';
import { getPublicAppUrl } from '@/lib/runtime/public-url';

/** 令牌只告诉页面有没有填。通知地址要给管理员复制，单独返回 */
async function view() {
  const [settings, auth, sync, failed] = await Promise.all([readBillingSettings(), getAuthSettings(), getChannelSync('afdian'), listFailedReports()]);
  const { profilehub } = auth.providers;
  const { token, noticeKey, ...afdian } = settings.channels.afdian;
  return {
    settings: { ...settings, channels: { afdian } },
    afdian: {
      hasToken: Boolean(token),
      noticeUrl: noticeKey ? `${getPublicAppUrl()}/api/billing/notify/afdian?key=${noticeKey}` : null,
      sync: sync?.account === afdian.userId ? { at: sync.at, ok: sync.ok } : null,
    },
    reports: { ready: reportsReady(), failed },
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

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = billingSettingsSchema.safeParse(body);
  if (!parsed.success) return fail('invalid', 400);
  const next = parsed.data;
  const current = await readBillingSettings();
  const sold = await findRemovedSoldCode(current, next);
  if (sold) return fail('sold', 409, { code: sold });

  // 更新前打开的页面不带这两项，保存时不能清掉
  if (body?.contact === undefined) next.contact = current.contact;
  if (body?.reports === undefined) next.reports = { ...current.reports };
  // 买家要能找到人退款
  if (next.salesOpen && !next.contact) return fail('contactMissing', 400);

  // 从打开的时候算起，以前的订单不报
  for (const target of ['onead', 'onetrack'] as const) {
    next.reports[target] = next.reports[target] === null ? null : (current.reports[target] ?? Date.now());
  }

  const saved = current.channels.afdian;
  const { afdian } = next.channels;
  // 令牌留空表示不修改。换了账号要重新填，清空账号时一起清掉
  if (afdian.userId === saved.userId) afdian.token ||= saved.token;
  afdian.noticeKey = afdian.userId ? saved.noticeKey : '';
  if (afdian.userId && !afdian.token) return fail('channelMissing', 400);
  await saveBillingSettings(next);
  clearPlanCache();
  return NextResponse.json(await view());
}
