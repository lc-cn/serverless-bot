import { createHash } from 'node:crypto';
import { z } from 'zod';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { secretEquals } from '@/lib/webhook/verify-secret';
import type { BillingSettings } from '../billing-settings';
import type { BoughtSku, ConfirmedPayment, PaymentChannel } from './types';

/** 接口说明：https://guide.afdian.com/creator/developer */
const API = 'https://afdian.com/api/open';
const PAID = 2;

/**
 * 只取用到的字段。订单里还有收货人的姓名、电话和地址，不保存也不写日志。
 * 除了编号，别的字段读不懂时留空，之后由管理员处理。
 */
const orderSchema = z.object({
  out_trade_no: z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1).max(128)),
  plan_id: z.coerce.string().catch(''),
  month: z.coerce.number().int().min(1).max(1200).nullable().catch(null),
  total_amount: z.coerce.number().min(0).catch(0),
  status: z.coerce.number().catch(0),
  remark: z.coerce.string().nullish().catch(null),
  create_time: z.coerce.number().nullish().catch(null),
});
type AfdianOrder = z.infer<typeof orderSchema>;

const listSchema = z.object({
  ec: z.literal(200),
  data: z.object({ list: z.array(z.unknown()), total_page: z.coerce.number().default(1) }),
});

export function signRequest(token: string, userId: string, params: string, ts: number): string {
  return createHash('md5').update(`${token}params${params}ts${ts}user_id${userId}`).digest('hex');
}

async function queryOrders(settings: BillingSettings, query: Record<string, unknown>) {
  const { userId, token } = settings.channels.afdian;
  const params = JSON.stringify(query);
  const ts = Math.floor(Date.now() / 1000);
  const res = await outboundFetch(`${API}/query-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, params, ts, sign: signRequest(token, userId, params, ts) }),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`爱发电返回 HTTP ${res.status}`);
  const body: unknown = await res.json();
  const parsed = listSchema.safeParse(body);
  if (!parsed.success) throw new Error(`爱发电查询失败，错误码 ${Number((body as { ec?: unknown } | null)?.ec) || '未知'}`);
  return parsed.data.data;
}

/** 买家可能改过大小写或在前后加了字 */
function findReference(remark: string): string | null {
  const [text] = remark.match(/SB-[0-9a-f]{24}/i) ?? [];
  return text ? `SB-${text.slice(3).toLowerCase()}` : null;
}

function toPayment(settings: BillingSettings, order: AfdianOrder): ConfirmedPayment | null {
  if (order.status !== PAID) return null;
  const created = (order.create_time ?? 0) * 1000;
  const now = Date.now();
  return {
    tradeNo: order.out_trade_no,
    reference: findReference(order.remark ?? ''),
    paidCents: Math.round(order.total_amount * 100),
    paidAt: created > 0 && created <= now ? created : now,
    currency: 'CNY',
    bought: findBought(settings, order),
  };
}

function findBought(settings: BillingSettings, { plan_id, month }: AfdianOrder): BoughtSku | null {
  if (!plan_id || month === null) return null;
  const candidates = settings.tiers.flatMap((tier) =>
    tier.skus.flatMap((sku) => {
      const plan = sku.channels.afdian;
      return plan?.planId === plan_id ? [{ tier, sku, unit: plan.monthsPerUnit, months: month * plan.monthsPerUnit }] : [];
    }),
  );
  if (candidates.length === 0) return null;
  // 同一个方案可能对应几个规格，先找月数正好的
  const exact = candidates.find((c) => c.sku.months === c.months);
  const single = candidates.find((c) => c.sku.months === c.unit);
  const { tier, sku, months } = exact ?? single ?? candidates[0];
  return {
    planCode: tier.code,
    skuCode: sku.code,
    months,
    // 一次买了几份、又没有这么长的规格时，按单份的价格乘
    priceCents: exact ? exact.sku.priceCents : single ? single.sku.priceCents * month : null,
  };
}

/** 有编号就要处理，不能悄悄丢掉 */
function readOrder(raw: unknown): AfdianOrder | null {
  const { data } = orderSchema.safeParse(raw);
  if (!data) console.error('[billing] 爱发电返回了一笔没有编号的订单');
  return data ?? null;
}

export const afdian: PaymentChannel = {
  ready: ({ channels }) => Boolean(channels.afdian.userId && channels.afdian.token),

  account: ({ channels }) => channels.afdian.userId,

  checkoutUrl(sku, reference) {
    const plan = sku.channels.afdian;
    if (!plan) return null;
    const url = new URL('https://afdian.com/order/create');
    url.searchParams.set('plan_id', plan.planId);
    url.searchParams.set('product_type', '0');
    const units = sku.months / plan.monthsPerUnit;
    // 文档里没有写这个参数。不起作用时买家要自己选份数，到账按实际付的算
    if (units > 1) url.searchParams.set('month', String(units));
    url.searchParams.set('remark', reference);
    return url.toString();
  },

  acceptsNotice: ({ channels }, url) => secretEquals(url.searchParams.get('key'), channels.afdian.noticeKey),

  readNotice(body) {
    try {
      const tradeNo = (JSON.parse(body) as { data?: { order?: { out_trade_no?: unknown } } } | null)?.data?.order?.out_trade_no;
      return /^[\w-]{1,128}$/.test(String(tradeNo ?? '')) ? String(tradeNo) : null;
    } catch {
      return null;
    }
  },

  async fetchPayment(settings, tradeNo) {
    const { list } = await queryOrders(settings, { out_trade_no: tradeNo });
    const order = list.map(readOrder).find((o) => o?.out_trade_no === tradeNo);
    return order ? toPayment(settings, order) : null;
  },

  async listPayments(settings, page) {
    const { list, total_page } = await queryOrders(settings, { page });
    return {
      items: list.flatMap((o) => {
        const data = readOrder(o);
        return data ? [{ tradeNo: data.out_trade_no, payment: toPayment(settings, data) }] : [];
      }),
      more: page < total_page,
    };
  },

  noticeReply: (ok) => (ok ? { ec: 200, em: '' } : { ec: 500, em: 'failed' }),
};
