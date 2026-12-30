import { cookies } from 'next/headers';
import type { ReportResult } from '@/lib/billing/reports';

const DEFAULT_URL = 'https://ad.l2cl.link/api/postback';
const postbackUrl = () => process.env.ONEAD_POSTBACK_URL?.trim() || DEFAULT_URL;

export const ONEAD_CLICK_COOKIE = 'onead_click_id';

/**
 * 标准 S2S Postback：新用户注册成功后，若浏览器持有 OneAd 带来的 `onead_click_id` Cookie，
 * 异步通知 OneAd 核销注册转化奖励（永不阻塞注册主流程）。
 */
export async function reportOneAdConversion(input: {
  userId: string;
  email?: string | null;
}): Promise<void> {
  const secret = (process.env.ONEAD_POSTBACK_SECRET ?? '').trim();
  if (!secret) return;

  let clickId = '';
  try {
    const store = await cookies();
    clickId = store.get(ONEAD_CLICK_COOKIE)?.value?.trim() ?? '';
  } catch {
    return;
  }
  if (!clickId || clickId.length < 8 || clickId.length > 128) return;

  const url = postbackUrl();
  try {
    await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-OneAd-Postback-Secret': secret,
      },
      body: JSON.stringify({
        click_id: clickId,
        user_id: input.userId,
        ...(input.email ? { email: input.email } : {}),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.warn('[onead-postback] failed:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * 报告一笔首次付款。奖励由管理员在 OneAd 审核后发放。
 * 对方没有幂等编号，由调用方保证同一个人只报一次、不同时发。
 */
export async function sendOneAdPurchase(payload: Record<string, unknown>): Promise<ReportResult> {
  let res: Response;
  try {
    res = await fetch(postbackUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-OneAd-Postback-Secret': process.env.ONEAD_POSTBACK_SECRET?.trim() ?? '' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    return { state: 'retry', result: error instanceof Error ? error.name : 'network' };
  }
  if (res.status >= 500 || res.status === 429) return { state: 'retry', result: `HTTP ${res.status}` };
  if (!res.ok) return { state: 'attention', result: `HTTP ${res.status}` };
  const body = (await res.json().catch(() => null)) as { rewarded?: unknown; status?: unknown; reason?: unknown } | null;
  if (!body) return { state: 'attention', result: 'bad response' };
  const [status, reason] = [String(body.status ?? ''), String(body.reason ?? '')];
  if (body.rewarded === true || status === 'pending') return { state: 'sent', result: status === 'pending' ? 'pending' : 'rewarded' };
  // 没有配规则时对方不留记录，配好以后要重发
  if (reason === 'rule_disabled_or_zero') return { state: 'attention', result: reason };
  return { state: 'sent', result: `none: ${reason || status}` };
}
