import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

export const ORDER_STATUSES = ['pending', 'paid', 'review', 'refunded', 'closed'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** 管理员赠送的订单用这个渠道，金额为 0 */
export const MANUAL_CHANNEL = 'manual';

export interface Order {
  id: string;
  reference: string;
  userId: string | null;
  subject: string | null;
  planCode: string;
  skuCode: string;
  months: number;
  amountCents: number;
  paidCents: number | null;
  currency: string;
  channel: string;
  tradeNo: string | null;
  status: OrderStatus;
  createdAt: number;
  paidAt: number | null;
  refundedAt: number | null;
  refundedCents: number | null;
  affiliateClickId: string | null;
  note: string | null;
}

/** 字段和列的对应，读和写都用它 */
const COLUMNS: Record<keyof Order, string> = {
  id: 'id',
  reference: 'reference',
  userId: 'user_id',
  subject: 'subject',
  planCode: 'plan_code',
  skuCode: 'sku_code',
  months: 'months',
  amountCents: 'amount_cents',
  paidCents: 'paid_cents',
  currency: 'currency',
  channel: 'channel',
  tradeNo: 'trade_no',
  status: 'status',
  createdAt: 'created_at',
  paidAt: 'paid_at',
  refundedAt: 'refunded_at',
  refundedCents: 'refunded_cents',
  affiliateClickId: 'affiliate_click_id',
  note: 'note',
};
const KEYS = Object.keys(COLUMNS) as (keyof Order)[];
const NUMBERS = new Set<keyof Order>(['months', 'amountCents', 'paidCents', 'createdAt', 'paidAt', 'refundedAt', 'refundedCents']);

export function toOrder(row: Record<string, unknown>): Order {
  return Object.fromEntries(
    KEYS.map((k) => {
      const value = row[COLUMNS[k]] ?? null;
      return [k, value !== null && NUMBERS.has(k) ? Number(value) : value];
    }),
  ) as unknown as Order;
}

const insertIgnore = () => (getSqlDialect() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE');

/** 渠道订单号已经记过时不重复插入，返回 false */
export async function insertOrder(order: Order): Promise<boolean> {
  const { changes } = await db.execute(
    `${insertIgnore()} INTO billing_orders (${KEYS.map((k) => COLUMNS[k]).join(', ')}) VALUES (${KEYS.map(() => '?').join(', ')})`,
    KEYS.map((k) => order[k]),
  );
  return changes > 0;
}

export async function getOrder(id: string): Promise<Order | null> {
  const row = await db.queryOne('SELECT * FROM billing_orders WHERE id = ?', [id]);
  return row && toOrder(row);
}

export async function getOrderByTradeNo(channel: string, tradeNo: string): Promise<Order | null> {
  const row = await db.queryOne('SELECT * FROM billing_orders WHERE channel = ? AND trade_no = ?', [channel, tradeNo]);
  return row && toOrder(row);
}

export type BillingEventType = 'purchase.completed' | 'purchase.revoked' | 'order.gifted' | 'order.refund';

/** 同一编号只记一次，返回是不是这次记下的 */
export async function appendEvent(event: {
  id: string;
  orderId: string;
  type: BillingEventType;
  actor: string;
  payload: Record<string, unknown>;
}): Promise<boolean> {
  const { changes } = await db.execute(
    `${insertIgnore()} INTO billing_events (id, order_id, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [event.id, event.orderId, event.type, event.actor, JSON.stringify(event.payload), Date.now()],
  );
  return changes > 0;
}

export async function getEvent(id: string): Promise<{ actor: string; payload: unknown; createdAt: number } | null> {
  const row = await db.queryOne<{ actor: string; payload: string; created_at: number }>(
    'SELECT actor, payload, created_at FROM billing_events WHERE id = ?',
    [id],
  );
  return row && { actor: row.actor, payload: JSON.parse(row.payload), createdAt: Number(row.created_at) };
}
