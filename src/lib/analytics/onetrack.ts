import { cookies } from 'next/headers';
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

async function postIngest(payload: Record<string, unknown>): Promise<void> {
  const { writeKey, ingestUrl } = getConfig();
  if (!writeKey) return;
  try {
    await fetch(ingestUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-OneTrack-Write-Key': writeKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    console.warn('[onetrack] ingest failed:', err instanceof Error ? err.message : String(err));
  }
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

/** 非阻塞服务端事件上报（严格匹配 OneTrack Schema，失败仅告警，永不阻塞主业务） */
export function trackOneTrackServerEvent(input: {
  event: string;
  userId?: string | null;
  anonId?: string | null;
  platform?: 'server' | 'bot' | 'web';
  properties: Record<string, string | number | boolean | undefined | null>;
}): void {
  if (!(process.env.ONETRACK_WRITE_KEY ?? '').trim()) return;
  const cleanProps: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input.properties)) {
    if (v === undefined || v === null) continue;
    cleanProps[k] = typeof v === 'string' ? v.slice(0, 1024) : v;
  }
  const eventPayload: Record<string, unknown> = {
    event: input.event,
    properties: cleanProps,
    platform: input.platform ?? 'server',
    timestamp: Math.floor(Date.now() / 1000),
  };
  if (input.userId?.trim()) eventPayload.userId = input.userId.trim();
  if (input.anonId?.trim()) eventPayload.anonId = input.anonId.trim();

  inBackground(postIngest({ events: [eventPayload] }));
}
