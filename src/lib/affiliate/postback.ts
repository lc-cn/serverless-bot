import { cookies } from 'next/headers';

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

  const url = (process.env.ONEAD_POSTBACK_URL ?? 'https://ad.l2cl.link/api/postback').trim();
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
