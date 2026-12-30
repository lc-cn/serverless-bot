import { NextResponse } from 'next/server';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { readBillingSettings } from '@/lib/billing/billing-settings';
import { getChannel } from '@/lib/billing/channels';
import { getChannelSync, reconcile } from '@/lib/billing/orders/reconcile';
import { apiMessage } from '@/lib/i18n/api-message';

/** 立即核对付款，也用来检查渠道的账号和令牌填得对不对 */
export async function POST() {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const settings = await readBillingSettings();
  if (!getChannel('afdian')!.ready(settings)) return NextResponse.json({ error: await apiMessage('billing.channelMissing') }, { status: 400 });
  try {
    const count = await reconcile('afdian', settings);
    return NextResponse.json({ count, sync: await getChannelSync('afdian') });
  } catch (e) {
    console.error('[billing] 核对付款失败', e);
    return NextResponse.json({ error: await apiMessage('billing.channelFailed') }, { status: 502 });
  }
}
