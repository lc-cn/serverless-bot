import { cookies } from 'next/headers';
import { shouldRetry, type ReportResult } from '@/lib/billing/report-result';

const DEFAULT_URL = 'https://ad.l2cl.link/api/postback';
const postbackUrl = () => process.env.ONEAD_POSTBACK_URL?.trim() || DEFAULT_URL;

export const ONEAD_CLICK_COOKIE = 'onead_click_id';

export const readClickId = async (): Promise<string | null> => {
  const id = (await cookies()).get(ONEAD_CLICK_COOKIE)?.value?.trim() ?? '';
  return id.length >= 8 && id.length <= 128 ? id : null;
};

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

  const clickId = await readClickId().catch(() => null);
  if (!clickId) return;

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

type Reply = { status: number; body: { rewarded?: unknown; status?: unknown; reason?: unknown; error?: unknown; duplicate?: unknown } | null };

function parseBody(text: string): Reply['body'] {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 对方按订单和退款编号去重，没收到回复时可以用同样的内容再发 */
async function post(path: string, payload: Record<string, unknown>): Promise<Reply | string> {
  try {
    const res = await fetch(`${postbackUrl().replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-OneAd-Postback-Secret': process.env.ONEAD_POSTBACK_SECRET?.trim() ?? '' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    return { status: res.status, body: parseBody(text) };
  } catch (error) {
    return error instanceof Error ? error.name : 'network';
  }
}

/** 没有收下的，按状态码决定要不要再发 */
function refused({ status, body }: Reply): ReportResult {
  const code = typeof body?.error === 'string' ? ` ${body.error}` : '';
  return { state: shouldRetry(status) ? 'retry' : 'attention', result: `HTTP ${status}${code}` };
}
/** 对方说以前收到过的，记下来方便核对 */
const noted = (result: string, body: Reply['body']) => (body?.duplicate === true ? `${result} (duplicate)` : result);
const isOk = (status: number) => status >= 200 && status < 300;

/** OneAd 那边还没设置好，改好以后要重发 */
export const ONEAD_NOT_SET_UP = ['rule_disabled_or_zero', 'site_disabled', 'campaign_disabled'];
/** 对方收到了，但不给奖励 */
export const UNREWARDED = 'unrewarded';

/** 报告注册或首次付款。奖励由管理员在 OneAd 审核后发放 */
export async function sendOneAdConversion(payload: Record<string, unknown>): Promise<ReportResult> {
  const reply = await post('', payload);
  if (typeof reply === 'string') return { state: 'retry', result: reply };
  if (!isOk(reply.status)) return refused(reply);
  if (!reply.body) return { state: 'attention', result: 'bad response' };
  const [status, reason] = [String(reply.body.status ?? ''), String(reply.body.reason ?? '')];
  if (ONEAD_NOT_SET_UP.includes(reason)) return { state: 'attention', result: reason };
  if (reply.body.rewarded === true || status === 'pending') return { state: 'sent', result: noted(status === 'pending' ? 'pending' : 'rewarded', reply.body) };
  return { state: 'sent', result: noted(`${UNREWARDED}: ${reason || status}`, reply.body) };
}

/** 退款后撤销奖励。unrewarded：购买时本来就没有奖励 */
export async function sendOneAdReverse(payload: Record<string, unknown>, unrewarded: boolean): Promise<ReportResult> {
  const reply = await post('/reverse', payload);
  if (typeof reply === 'string') return { state: 'retry', result: reply };
  if (isOk(reply.status)) return { state: 'sent', result: noted(String(reply.body?.status ?? 'ok'), reply.body) };
  const code = reply.body?.error ?? reply.body?.reason;
  if (reply.status === 503 && code === 'reverse_not_enabled') return { state: 'wait', result: code };
  if (reply.status === 404 && code === 'conversion_not_found' && unrewarded) return { state: 'sent', result: UNREWARDED };
  return refused(reply);
}
