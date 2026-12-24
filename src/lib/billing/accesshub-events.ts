import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/lib/data-layer';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import {
  getAccessHubSettings,
  getAccessHubSync,
  saveAccessHubSync,
  type AccessHubSettings,
} from './accesshub-settings';
import { clearPlanCache } from './plan';

/** 事件格式见 AccessHub 的 docs/purchase-events.md */
const purchaseEventSchema = z.object({
  type: z.enum(['purchase.completed', 'purchase.revoked']),
  version: z.literal(1),
  occurredAt: z.string().refine((v) => Number.isFinite(Date.parse(v))),
  data: z.object({
    grantId: z.string().min(1),
    product: z.string().min(1),
    months: z.number().int().min(1).max(1200),
    buyer: z.object({ issuer: z.string().min(1), subject: z.string().min(1) }),
  }),
});

const MAX_AGE_SEC = 5 * 60;

export function verifyEventSignature(secret: string, headers: Headers, body: string): boolean {
  const id = headers.get('x-accesshub-event-id') ?? '';
  const timestamp = headers.get('x-accesshub-timestamp') ?? '';
  if (!id || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SEC) return false;
  const expected = `v1=${createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(headers.get('x-accesshub-signature') ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export type RecordResult = 'saved' | 'ignored' | 'invalid';

/**
 * 保存一条购买事件。重复或乱序到达的结果相同：开通和撤销各写一列，撤销过的权益不再生效。
 */
export async function recordPurchaseEvent(raw: unknown): Promise<RecordResult> {
  const type = (raw as { type?: unknown } | null)?.type;
  // 以后新增的事件类型
  if (typeof type === 'string' && !type.startsWith('purchase.')) return 'ignored';
  const parsed = purchaseEventSchema.safeParse(raw);
  if (!parsed.success) return 'invalid';

  const { data, occurredAt } = parsed.data;
  const at = Date.parse(occurredAt);
  const completed = parsed.data.type === 'purchase.completed';
  const insert = `INSERT INTO accesshub_purchases
    (grant_id, issuer, subject, product, months, completed_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?)`;
  await db.execute(
    getSqlDialect() === 'mysql'
      ? `${insert} ON DUPLICATE KEY UPDATE
           completed_at = COALESCE(completed_at, VALUES(completed_at)),
           revoked_at = COALESCE(revoked_at, VALUES(revoked_at))`
      : `${insert} ON CONFLICT(grant_id) DO UPDATE SET
           completed_at = COALESCE(accesshub_purchases.completed_at, excluded.completed_at),
           revoked_at = COALESCE(accesshub_purchases.revoked_at, excluded.revoked_at)`,
    [
      data.grantId,
      data.buyer.issuer,
      data.buyer.subject,
      data.product,
      data.months,
      completed ? at : null,
      completed ? null : at,
    ]
  );
  clearPlanCache();
  return 'saved';
}

async function request(settings: AccessHubSettings, path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${settings.baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${settings.token}` },
    // 不把令牌带到别的地址
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`AccessHub 返回 HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

const MAX_PAGES = 20;

/**
 * 读取推送期间遗漏的事件，返回处理的条数。
 * retrySkipped：之前有跳过的事件时从头读取
 */
export async function syncPurchases({ retrySkipped = false } = {}): Promise<number> {
  const settings = await getAccessHubSettings();
  if (!settings.enabled) return 0;
  const source = createHash('sha256')
    .update(`${settings.baseUrl}\n${settings.token}`)
    .digest('base64url');
  const last = await getAccessHubSync();
  const resume = last?.source === source && !(retrySkipped && last.skipped > 0);
  let cursor = resume ? last.cursor : 0;
  let skipped = resume ? last.skipped : 0;
  let count = 0;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await request(settings, `/api/downstream/v1/events?after=${cursor}&limit=100`);
      const { events, nextCursor, hasMore } = z
        .object({ events: z.array(z.unknown()), nextCursor: z.number().int(), hasMore: z.boolean() })
        .parse(body);
      for (const event of events) {
        if ((await recordPurchaseEvent(event)) === 'invalid') {
          // 跳过，不让一条坏事件挡住其他用户；设置页会显示条数
          skipped += 1;
          console.error('[accesshub] 无法识别的购买事件', (event as { id?: unknown } | null)?.id);
        }
      }
      count += events.length;
      cursor = nextCursor;
      await saveAccessHubSync({ source, cursor, at: Date.now(), ok: true, skipped });
      if (!hasMore) break;
    }
  } catch (error) {
    await saveAccessHubSync({ source, cursor, at: Date.now(), ok: false, skipped });
    throw error;
  }
  return count;
}

const SYNC_INTERVAL_MS = 5 * 60_000;

/** 由每分钟的定时任务调用，隔几分钟读取一次；失败只记日志，不影响用户的定时任务 */
export async function syncPurchasesIfDue(): Promise<void> {
  try {
    if (!(await getAccessHubSettings()).enabled) return;
    const last = await getAccessHubSync();
    if (last && Date.now() - last.at < SYNC_INTERVAL_MS - 5000) return;
    await syncPurchases();
  } catch (error) {
    console.error('[accesshub] 读取购买记录失败', error);
  }
}

let purchaseUrlCache: { key: string; until: number; map: Record<string, string | null> } | null = null;

/** 批量获取所有 AccessHub 商品的购买页地址（供多档定价页与账单页使用） */
export async function getPurchaseUrlsByProduct(): Promise<Record<string, string | null>> {
  const settings = await getAccessHubSettings();
  if (!settings.enabled || !settings.baseUrl || !settings.token) return {};
  const key = `${settings.baseUrl}\n${settings.token}`;
  if (purchaseUrlCache?.key === key && purchaseUrlCache.until > Date.now()) {
    return purchaseUrlCache.map;
  }
  const map: Record<string, string | null> = {};
  let ok = false;
  try {
    const { products } = z
      .object({ products: z.array(z.object({ product: z.string(), purchaseUrl: z.string().nullable() })) })
      .parse(await request(settings, '/api/downstream/v1/products'));
    for (const p of products) {
      map[p.product] = p.purchaseUrl && /^https?:\/\//i.test(p.purchaseUrl) ? p.purchaseUrl : null;
    }
    ok = true;
  } catch (error) {
    console.error('[accesshub] 读取商品失败', error);
  }
  purchaseUrlCache = { key, map, until: Date.now() + (ok ? 5 * 60_000 : 30_000) };
  return map;
}

/** 购买页地址。商品没有连接支付渠道或 AccessHub 暂时不可用时返回 null */
export async function getPurchaseUrl(productOverride?: string): Promise<string | null> {
  const settings = await getAccessHubSettings();
  if (!settings.enabled) return null;
  const target = productOverride ?? settings.product;
  if (!target) return null;
  const map = await getPurchaseUrlsByProduct();
  return map[target] ?? null;
}
