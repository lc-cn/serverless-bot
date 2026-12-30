import { cookies } from 'next/headers';
import { shouldRetry, type ReportResult } from '@/lib/billing/report-result';
import { inBackground } from '@/lib/shared/in-background';

const DEFAULT_PRODUCT_ID = 'ot_80q16z8kyj9x';
const DEFAULT_INGEST_URL = 'https://track.l2cl.link/api/v1/ingest';
export const ONETRACK_ANON_COOKIE = 'onetrack_aid';

function getConfig() {
  const writeKey = (process.env.ONETRACK_WRITE_KEY ?? '').trim();
  const productId = (process.env.ONETRACK_PRODUCT_ID ?? DEFAULT_PRODUCT_ID).trim() || DEFAULT_PRODUCT_ID;
  const ingestUrl = (process.env.ONETRACK_INGEST_URL ?? DEFAULT_INGEST_URL).trim() || DEFAULT_INGEST_URL;
  return { writeKey, productId, ingestUrl };
}

export async function readOneTrackAnonCookie(): Promise<string | undefined> {
  try {
    const store = await cookies();
    const raw = store.get(ONETRACK_ANON_COOKIE)?.value?.trim();
    if (!raw || raw.length > 256) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

/** 没有发出或没有收到回复时返回 null。对方只收下一部分时是 207，全部拒绝时是 422，reason 是拒绝的原因 */
async function postIngest(payload: Record<string, unknown>): Promise<{ status: number; reason: string } | null> {
  const { writeKey, ingestUrl } = getConfig();
  if (!writeKey) return null;
  try {
    const res = await fetch(ingestUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-OneTrack-Key': writeKey,
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok || res.status === 207) console.warn('[onetrack] ingest rejected:', res.status);
    const reason = res.ok && res.status !== 207 ? '' : await res.json().then(readReason, () => '');
    return { status: res.status, reason };
  } catch (err) {
    console.warn('[onetrack] ingest failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

function readReason(body: { error?: unknown; errors?: { reason?: unknown }[] } | null): string {
  const reason = body?.errors?.[0]?.reason ?? body?.error;
  return typeof reason === 'string' ? reason : '';
}

/** 将前端匿名访客 anon_id 与登录用户 user_id 归并，自动回填过去 7 天事件 */
export function linkOneTrackIdentity(userId: string, anonId?: string | null): void {
  const cleanUser = userId.trim();
  const cleanAnon = anonId?.trim() ?? '';
  if (!cleanUser || !cleanAnon) return;
  if (!(process.env.ONETRACK_WRITE_KEY ?? '').trim()) return;
  inBackground(
    postIngest({
      type: 'identify',
      anon_id: cleanAnon,
      user_id: cleanUser,
    }),
  );
}

interface ServerEvent {
  event: string;
  userId?: string | null;
  anonId?: string | null;
  platform?: 'server' | 'bot' | 'web';
  /** 对方按它去重，重试时不变 */
  eventId?: string;
  /** 发生的时间（毫秒），默认现在 */
  at?: number | null;
  properties: Record<string, string | number | boolean | undefined | null>;
}

function toPayload(input: ServerEvent): Record<string, unknown> {
  const cleanProps: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input.properties)) {
    if (v === undefined || v === null) continue;
    cleanProps[k] = typeof v === 'string' ? v.slice(0, 1024) : v;
  }
  const eventPayload: Record<string, unknown> = {
    event: input.event,
    properties: cleanProps,
    platform: input.platform ?? 'server',
    timestamp: Math.floor((input.at ?? Date.now()) / 1000),
  };
  if (input.eventId) eventPayload.event_id = input.eventId;
  if (input.userId?.trim()) eventPayload.userId = input.userId.trim();
  if (input.anonId?.trim()) eventPayload.anonId = input.anonId.trim();
  return { events: [eventPayload] };
}

/** 非阻塞服务端事件上报（严格匹配 OneTrack Schema，失败仅告警，永不阻塞主业务） */
export function trackOneTrackServerEvent(input: ServerEvent): void {
  if (!(process.env.ONETRACK_WRITE_KEY ?? '').trim()) return;
  inBackground(postIngest(toPayload(input)));
}

/** 等对方回复的上报。带 eventId，对方会去重，没收到回复时可以用同样的内容再发 */
export async function sendOneTrackEvent(input: ServerEvent & { eventId: string }): Promise<ReportResult> {
  const reply = await postIngest(toPayload(input));
  if (reply === null) return { state: 'retry', result: 'network' };
  const { status, reason } = reply;
  if (shouldRetry(status)) return { state: 'retry', result: `HTTP ${status}` };
  // 只有一条，部分拒绝就是这条被拒绝。409 是同一个编号的内容变了
  if (status < 200 || status >= 300 || status === 207) return { state: 'attention', result: `HTTP ${status} ${reason}`.trim() };
  return { state: 'sent', result: `HTTP ${status}` };
}
