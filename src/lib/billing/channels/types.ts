import type { BillingSettings, BillingSku } from '../billing-settings';

/** 渠道接口查到的一笔已完成的付款 */
export interface ConfirmedPayment {
  tradeNo: string;
  /** 下单时带过去的编号。买家可能改掉，所以可能没有 */
  reference: string | null;
  paidCents: number;
  paidAt: number;
  currency: string;
  /** 按实际付款的商品算出来的规格；不是设置里的商品时为 null */
  bought: BoughtSku | null;
}

export interface BoughtSku {
  planCode: string;
  skuCode: string;
  months: number;
  /** 这些月数现在的价格；没有对应的价格时为 null */
  priceCents: number | null;
}

export interface PaymentPage {
  /** 新的在前。没有付款的，payment 为 null */
  items: { tradeNo: string; payment: ConfirmedPayment | null }[];
  more: boolean;
}

/** 收款渠道。订单代码只用这几个方法，不判断是哪个渠道 */
export interface PaymentChannel {
  /** 已经填好，可以收款 */
  ready(settings: BillingSettings): boolean;
  /** 收款账号，换了以后以前的核对位置作废 */
  account(settings: BillingSettings): string;
  /** 这个规格没有在渠道里设置时返回 null */
  checkoutUrl(sku: BillingSku, reference: string): string | null;
  /** 通知是不是发给我们的，只看地址里的密钥 */
  acceptsNotice(settings: BillingSettings, url: URL): boolean;
  /** 通知里的渠道订单号。通知只当提醒，内容要再查询一次 */
  readNotice(body: string): string | null;
  /** 查不到或没有付款时返回 null，查询失败时抛错 */
  fetchPayment(settings: BillingSettings, tradeNo: string): Promise<ConfirmedPayment | null>;
  listPayments(settings: BillingSettings, page: number): Promise<PaymentPage>;
  /** 收到通知后的回复 */
  noticeReply(ok: boolean): object;
}
