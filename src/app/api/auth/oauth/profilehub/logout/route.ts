import { NextRequest, NextResponse } from 'next/server';
import { getAuthSettings } from '@/lib/auth';
import { InvalidLogoutToken, verifyLogoutToken } from '@/lib/auth/profilehub-logout';
import { storage } from '@/lib/persistence';

const reply = (status: number, body: object) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** 旧版通知格式，OneID 已改用 /api/webhooks/oneid，下个版本删除。
 * ProfileHub 停用或删除账号时调用（OIDC Back-Channel Logout），让该用户已有的会话失效 */
export async function POST(req: NextRequest) {
  const { baseUrl, clientId } = (await getAuthSettings()).providers.profilehub;
  const token = new URLSearchParams(await req.text()).get('logout_token');
  if (!token || !baseUrl?.trim() || !clientId?.trim()) {
    return reply(400, { error: 'invalid_request' });
  }

  try {
    const { sub, revokedAt } = await verifyLogoutToken(token, {
      issuer: baseUrl.trim(),
      clientId: clientId.trim(),
    });
    // 没有对应用户也算成功，ProfileHub 会通知所有应用
    await storage.revokeOAuthSessions('profilehub', sub, revokedAt);
    return reply(200, { ok: true });
  } catch (error) {
    if (error instanceof InvalidLogoutToken) return reply(400, { error: 'invalid_request' });
    console.error('[profilehub] 处理停用通知失败', error);
    return reply(503, { error: 'temporarily_unavailable' });
  }
}
