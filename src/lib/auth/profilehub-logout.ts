import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/** 令牌不合格，重试也没用 */
export class InvalidLogoutToken extends Error {}

const keySets = new Map<string, JWTVerifyGetKey>();

async function getKeySet(issuer: string): Promise<JWTVerifyGetKey> {
  const cached = keySets.get(issuer);
  if (cached) return cached;
  const res = await fetch(`${issuer}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`ProfileHub Discovery 返回 ${res.status}`);
  const { issuer: actual, jwks_uri } = (await res.json()) as { issuer?: string; jwks_uri?: string };
  if (actual !== issuer || !jwks_uri) throw new Error('ProfileHub Discovery 内容与配置不一致');
  const keySet = createRemoteJWKSet(new URL(jwks_uri), { timeoutDuration: 4000 });
  keySets.set(issuer, keySet);
  return keySet;
}

/**
 * 校验 OIDC Back-Channel Logout 令牌，返回用户编号和事件时间（Unix 秒）。
 * 令牌不合格时抛 InvalidLogoutToken；取不到公钥等暂时性问题抛其他错误。
 */
export async function verifyLogoutToken(
  token: string,
  { issuer, clientId }: { issuer: string; clientId: string }
): Promise<{ sub: string; revokedAt: number }> {
  try {
    // 先看签发方，无关的令牌不触发网络请求
    if (decodeJwt(token).iss !== issuer) throw new Error('iss');
  } catch {
    throw new InvalidLogoutToken('签发方不符');
  }

  const keySet = await getKeySet(issuer);
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keySet, {
      issuer,
      audience: clientId,
      algorithms: ['RS256'],
      typ: 'logout+jwt',
      requiredClaims: ['sub', 'iat', 'exp', 'jti', 'events'],
      clockTolerance: 30,
    }));
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    // 其余错误来自读取公钥（包括刚更换、还没读到的公钥），稍后重试可能成功
    if (/^ERR_(JWT|JWS|JOSE_ALG)/.test(code)) {
      throw new InvalidLogoutToken(code);
    }
    throw error;
  }

  const events = payload.events as Record<string, unknown> | null;
  if (typeof events !== 'object' || !events || !(LOGOUT_EVENT in events) || 'nonce' in payload) {
    throw new InvalidLogoutToken('不是登出通知');
  }
  const toe = Number(payload.toe ?? payload.iat);
  if (!payload.sub || !Number.isFinite(toe)) throw new InvalidLogoutToken('缺少用户或时间');
  // 事件时间不会晚于签发时间，否则之后的正常登录也会失效
  return { sub: payload.sub, revokedAt: Math.min(toe, Number(payload.iat)) };
}
