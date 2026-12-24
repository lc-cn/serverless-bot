import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth/auth-settings';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { syncPurchases } from '@/lib/billing/accesshub-events';
import {
  accessHubSettingsSchema,
  getAccessHubSettings,
  getAccessHubSync,
  readAccessHubSettings,
  saveAccessHubSettings,
} from '@/lib/billing/accesshub-settings';
import { clearPlanCache } from '@/lib/billing/plan';

/** 令牌和密钥只告诉前端有没有填，不返回内容 */
async function view() {
  const { token, signingSecret, ...settings } = await getAccessHubSettings();
  const sync = await getAccessHubSync();
  const profilehub = (await getAuthSettings()).providers.profilehub;
  return {
    settings: { ...settings, hasToken: Boolean(token), hasSigningSecret: Boolean(signingSecret) },
    sync: sync && { at: sync.at, ok: sync.ok, skipped: sync.skipped },
    profilehubReady: Boolean(profilehub.enabled && profilehub.baseUrl?.trim()),
  };
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** 令牌随请求发出，只允许 HTTPS；本机调试除外 */
function normalizeBaseUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function GET() {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  return NextResponse.json(await view());
}

export async function PUT(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;

  const parsed = accessHubSettingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail('invalid');
  const current = await readAccessHubSettings();
  const input = parsed.data;
  const baseUrl = input.baseUrl.trim() ? normalizeBaseUrl(input.baseUrl) : '';
  if (baseUrl === null) return fail('invalidUrl');

  // 留空表示不修改；换了地址就要重新填写，不把原来的令牌发给新地址
  const moved = Boolean(current.baseUrl) && baseUrl !== current.baseUrl;
  const next = {
    ...input,
    // 表单里没有多档套餐，不传时保留原来的
    tiers: input.tiers ?? current.tiers,
    baseUrl,
    product: input.product.trim(),
    token: input.token.trim() || (moved ? '' : current.token),
    signingSecret: input.signingSecret.trim() || (moved ? '' : current.signingSecret),
  };
  if (next.enabled && !(next.baseUrl && next.product && next.token && next.signingSecret)) {
    return fail('incomplete');
  }
  await saveAccessHubSettings(next);
  clearPlanCache();
  return NextResponse.json(await view());
}

/** 立即读取购买记录，也用来检查地址和令牌是否可用 */
export async function POST() {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  if (!(await getAccessHubSettings()).enabled) return fail('disabled');
  try {
    const count = await syncPurchases({ retrySkipped: true });
    return NextResponse.json({ ...(await view()), count });
  } catch (e) {
    console.error('[accesshub] 读取购买记录失败', e);
    return fail('syncFailed', 502);
  }
}
