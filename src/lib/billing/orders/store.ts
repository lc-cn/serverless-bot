import { randomBytes } from 'node:crypto';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';

export const ORDER_STATUSES = ['pending', 'paid', 'review', 'refunded', 'closed'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** 管理员赠送的订单用这个渠道，金额为 0 */
export const MANUAL_CHANNEL = 'manual';

/** 带到付款页的编号，用来认出是哪张订单 */
export const newReference = () => `SB-${randomBytes(12).toString('hex')}`;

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

/** 带着这个编号去付款的订单。同一编号可能付过多次，先建的在前 */
export async function getOrdersByReference(channel: string, reference: string): Promise<Order[]> {
  const rows = await db.query('SELECT * FROM billing_orders WHERE channel = ? AND reference = ? ORDER BY created_at, id', [channel, reference]);
  return rows.map(toOrder);
}

/** 给定的渠道订单号里，哪些已经记过 */
export async function findKnownTradeNos(channel: string, tradeNos: string[]): Promise<Set<string>> {
  if (tradeNos.length === 0) return new Set();
  const rows = await db.query<{ trade_no: string }>(
    `SELECT trade_no FROM billing_orders WHERE channel = ? AND trade_no IN (${tradeNos.map(() => '?').join(', ')})`,
    [channel, ...tradeNos],
  );
  return new Set(rows.map((r) => r.trade_no));
}

const ownedBy = (subjects: string[]) => (subjects.length ? `(user_id = ? OR subject IN (${subjects.map(() => '?').join(', ')}))` : 'user_id = ?');

/** 只有本人能读。重新注册过的，按 OneID 用户编号认人 */
export async function getOwnOrder(id: string, userId: string, subjects: string[]): Promise<Order | null> {
  const row = await db.queryOne(`SELECT * FROM billing_orders WHERE id = ? AND ${ownedBy(subjects)}`, [id, userId, ...subjects]);
  return row && toOrder(row);
}

/** 给买家看的状态：付了款但管理员决定不开通的，和没付款就关闭的分开 */
export type BuyerOrderStatus = OrderStatus | 'ignored';
export const isIgnored = (order: Pick<Order, 'status' | 'tradeNo'>) => order.status === 'closed' && order.tradeNo !== null;
export const buyerStatus = (order: Order): BuyerOrderStatus => (isIgnored(order) ? 'ignored' : order.status);

/** 最近的订单，不含没付款就关闭的 */
export async function listOwnOrders(userId: string, subjects: string[]): Promise<Order[]> {
  const rows = await db.query(
    `SELECT * FROM billing_orders WHERE (status <> 'closed' OR trade_no IS NOT NULL) AND ${ownedBy(subjects)} ORDER BY created_at DESC, id DESC LIMIT 20`,
    [userId, ...subjects],
  );
  return rows.map(toOrder);
}

/** 没付款的订单过一会儿就不再显示。之后到账仍然有效 */
export async function closeStaleOrders(olderThan: number): Promise<void> {
  await db.execute("UPDATE billing_orders SET status = 'closed' WHERE status = 'pending' AND created_at < ?", [olderThan]);
}

export type BillingEventType = 'purchase.completed' | 'purchase.revoked' | 'order.gifted' | 'order.refund' | 'order.reviewed' | 'plan.reminder';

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
