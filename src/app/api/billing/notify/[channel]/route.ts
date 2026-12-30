import { NextRequest, NextResponse } from 'next/server';
import { getBillingSettings } from '@/lib/billing/billing-settings';
import { getChannel } from '@/lib/billing/channels';
import { settlePayment } from '@/lib/billing/orders/settle';

/** 渠道的付款通知。只取渠道订单号，再向渠道查询，以查到的为准。没处理成时还有定时核对 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ channel: string }> }) {
  const { channel: name } = await params;
  const channel = getChannel(name);
  if (!channel) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const reply = (ok: boolean) => NextResponse.json(channel.noticeReply(ok), { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
  try {
    const settings = await getBillingSettings();
    if (!channel.acceptsNotice(settings, req.nextUrl)) return NextResponse.json({ error: 'invalid_key' }, { status: 401 });
    if (!channel.ready(settings)) return reply(false);
    const tradeNo = channel.readNotice(await req.text());
    const payment = tradeNo && (await channel.fetchPayment(settings, tradeNo));
    // 渠道后台的测试通知、别的商品的付款查不到或对不上，确认收到即可
    if (payment) await settlePayment(name, payment);
    return reply(true);
  } catch (error) {
    // 不打印通知内容，里面可能有收货人的信息
    console.error('[billing] 处理付款通知失败', { channel: name }, error);
    return reply(false);
  }
}
