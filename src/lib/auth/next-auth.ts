import NextAuth, { CredentialsSignin } from 'next-auth';
import type { Account, NextAuthConfig, User as NextAuthUser } from 'next-auth';
import { cookies } from 'next/headers';
import { routing } from '@/i18n/routing';
import Credentials from 'next-auth/providers/credentials';
import { initializeRBAC, storage } from '@/lib/persistence';
import { allowPasswordLogin } from '@/lib/security/rate-limit';
import { getUserPermissions, isEmergencyAdmin, rememberAdminTokens } from './admin';
import { getAuthSettings, profilehubReady } from './auth-settings';
import { PROFILEHUB_LINK_COOKIE, verifyProfilehubLink } from './oauth-link-cookie';
import { getPlatformSettings } from '@/lib/platform-settings';
import { readClickId, reportOneAdConversion, ONEAD_CLICK_COOKIE } from '@/lib/affiliate/postback';
import { reportSignup } from '@/lib/billing/reports';
import {
  linkOneTrackIdentity,
  readOneTrackAnonCookie,
  trackOneTrackServerEvent,
} from '@/lib/analytics/onetrack';
import type { User as AppUser } from '@/types/auth';
import { SYSTEM_ROLES, ExtendedSession, ExtendedJWT } from '@/types/auth';

if (
  typeof process !== 'undefined' &&
  process.env.NODE_ENV === 'production' &&
  !process.env.NEXTAUTH_SECRET?.trim() &&
  process.env.NEXT_PHASE !== 'phase-production-build'
) {
  console.warn(
    '[auth] 生产环境未设置 NEXTAUTH_SECRET，会话签名将不安全。请在环境变量中配置。',
  );
}

export async function userToAuthUser(user: AppUser) {
  const permissions = await getUserPermissions(user.id);
  return {
    id: user.id,
    name: user.name,
    email: user.email ?? '',
    image: user.image,
    roleIds: user.roleIds,
    permissions,
  };
}

/** 经推荐新注册的人，向 OneAd 报告一次。失败不影响注册 */
async function reportReferredSignup(sub: string, user: AppUser): Promise<void> {
  try {
    const clickId = await readClickId();
    if (clickId && !(await reportSignup(sub, clickId))) void reportOneAdConversion({ userId: user.id, email: user.email });
  } catch (error) {
    console.error('[auth] 推荐注册没有记下', error);
  }
}

async function signInWithProfilehub(user: NextAuthUser, account: Account, profile: Record<string, unknown>): Promise<boolean> {
  await initializeRBAC();
  const settings = await getAuthSettings();
  if (!profilehubReady(settings.providers.profilehub) || !profile.sub) return false;

  const sub = String(profile.sub);
  // 组织管理员可以替成员填任意邮箱，没验证过的不保存
  const email = profile.email_verified === true ? (profile.email as string) : undefined;
  const image = profile.picture as string | undefined;
  const name = (profile.name as string) || email?.split('@')[0];

  const cookieStore = await cookies();
  let linkUid = verifyProfilehubLink(cookieStore.get(PROFILEHUB_LINK_COOKIE)?.value);
  // 上次绑定没做完、又换了人登录时，不能绑到之前那个账号上
  if (linkUid && (await auth())?.user?.id !== linkUid) linkUid = null;
  cookieStore.delete(PROFILEHUB_LINK_COOKIE);

  // 只用 sub 认人，不按邮箱匹配或合并已有账号
  let existingUser = await storage.getUserByOAuthProvider('profilehub', sub);
  let isNewUser = false;
  const hasAffiliate = Boolean(cookieStore.get(ONEAD_CLICK_COOKIE)?.value?.trim());
  const anonId = await readOneTrackAnonCookie();
  if (!existingUser && linkUid) {
    const target = await storage.getUser(linkUid);
    if (!target?.isActive) return false;
    await storage.linkOAuthAccount({ userId: linkUid, provider: 'profilehub', providerAccountId: sub, email });
    existingUser = target;
  }
  if (!existingUser) {
    if (!settings.registrationEnabled) return false;
    // 邮箱已有账号时不自动合并：先用原方式登录，再到个人资料里绑定
    if (email && (await storage.getUserByEmail(email))) return false;
    existingUser = await storage.createUser({
      name: name || 'ProfileHub User',
      email,
      emailVerified: email ? new Date().toISOString() : undefined,
      image,
      oauthLinks: [{ provider: 'profilehub', providerAccountId: sub, email }],
      roleIds: [SYSTEM_ROLES.MEMBER.id],
      isActive: true,
    });
    isNewUser = true;
    await reportReferredSignup(sub, existingUser);
  }
  if (!existingUser.isActive) return false;

  linkOneTrackIdentity(existingUser.id, anonId);
  trackOneTrackServerEvent({
    event: 'auth_login',
    userId: existingUser.id,
    anonId,
    properties: {
      method: 'oneid',
      is_new_user: isNewUser,
      has_affiliate: hasAffiliate,
    },
  });

  await storage.updateUser(existingUser.id, {
    lastLoginAt: new Date().toISOString(),
    image,
    name: name || existingUser.name,
  });
  const linked = await storage.getOAuthAccount('profilehub', sub);
  if (linked) await rememberAdminTokens(linked.id, account);

  const ext = user as ExtendedJWT;
  ext.id = existingUser.id;
  ext.roleIds = existingUser.roleIds;
  ext.permissions = await getUserPermissions(existingUser.id);
  // 会话里只放本站保存的邮箱，没验证过的不带进来
  user.email = existingUser.email ?? null;
  return true;
}

class RateLimitedSignin extends CredentialsSignin {
  code = 'rate_limited';
}

/** 应急入口：只有本站管理员能用密码登录，其他人一律走 ProfileHub */
const emergencyProvider = Credentials({
  id: 'credentials-password',
  name: 'Password',
  credentials: {
    identifier: { label: 'Email or username', type: 'text' },
    password: { label: 'Password', type: 'password' },
  },
  async authorize(credentials, request) {
    const idf = String(credentials?.identifier || '').trim();
    if (!(await allowPasswordLogin(request.headers, idf))) throw new RateLimitedSignin();
    await initializeRBAC();
    const pw = String(credentials?.password || '');
    const u = await storage.authenticateLocalCredentials(idf, pw);
    if (!u || !(await isEmergencyAdmin(u.id))) return null;
    await storage.updateUser(u.id, { lastLoginAt: new Date().toISOString() });
    trackOneTrackServerEvent({
      event: 'auth_login',
      userId: u.id,
      properties: { method: 'password', is_new_user: false },
    });
    return userToAuthUser(u);
  },
});

async function buildProviders(): Promise<NextAuthConfig['providers']> {
  const providers: NextAuthConfig['providers'] = [];
  try {
    const ph = (await getAuthSettings()).providers.profilehub;
    if (profilehubReady(ph)) {
      providers.push({
        id: 'profilehub',
        name: 'ProfileHub',
        type: 'oidc',
        issuer: ph.baseUrl.trim(),
        clientId: ph.clientId.trim(),
        clientSecret: ph.clientSecret.trim(),
        // 角色要另外读取，之后还要用刷新令牌再查
        authorization: { params: { scope: `openid profile email${ph.adminRole ? ' offline_access permissions' : ''}` } },
        checks: ['pkce', 'state', 'nonce'],
      });
    }
  } catch (e) {
    console.warn('[auth] 无法从数据库加载 ProfileHub 配置，只能用应急入口登录：', e);
  }
  providers.push(emergencyProvider);
  return providers;
}

const sharedCallbacks: NextAuthConfig['callbacks'] = {
  async signIn({ user, account, profile }) {
    if (account?.provider === 'profilehub') return signInWithProfilehub(user, account, profile ?? {});
    return true;
  },

  async jwt({ token, user, account, profile, trigger }) {
    type J = ExtendedJWT & { userCheckedAt?: number; signedInAt?: number; revoked?: boolean };
    const extToken = token as unknown as J;
    if (user) {
      const extUser = user as unknown as ExtendedJWT;
      extToken.id = extUser.id;
      extToken.roleIds = extUser.roleIds;
      extToken.permissions = extUser.permissions;
      extToken.revoked = false;
      extToken.userCheckedAt = Date.now();
      // 停用通知的时间来自 ProfileHub，登录时间也用它签发的，避免两边时钟不一致
      const issuedAt = account?.provider === 'profilehub' ? Number(profile?.iat) : NaN;
      extToken.signedInAt = Number.isFinite(issuedAt) ? issuedAt : Math.floor(Date.now() / 1000);
    }

    const pl = await getPlatformSettings();
    const interval = pl.sessionUserCheckIntervalMs;
    const uid = extToken.id;
    const shouldRefresh =
      !!uid &&
      (trigger === 'update' ||
        !extToken.userCheckedAt ||
        Date.now() - extToken.userCheckedAt > interval);

    if (shouldRefresh && uid) {
      const freshUser = await storage.getUser(uid);
      extToken.userCheckedAt = Date.now();
      const revokedAt = await storage.getSessionsRevokedAt(uid);
      if (
        !freshUser?.isActive ||
        // 升级前的会话没有登录时间，收到过停用通知就当作失效
        (revokedAt > 0 && (extToken.signedInAt ?? 0) <= revokedAt)
      ) {
        extToken.revoked = true;
      } else {
        extToken.roleIds = freshUser.roleIds;
        extToken.permissions = await getUserPermissions(freshUser.id);
        extToken.onboardingCompletedAt = freshUser.onboardingCompletedAt ?? null;
      }
    }

    return token;
  },

  async session({ session, token }) {
    const extSession = session as unknown as ExtendedSession;
    const extToken = token as unknown as ExtendedJWT & { revoked?: boolean };
    if (extToken.revoked) {
      (extSession as unknown as { user: typeof extSession.user | null }).user = null;
      return session;
    }
    extSession.user.id = extToken.id;
    extSession.user.roleIds = extToken.roleIds;
    extSession.user.permissions = extToken.permissions;
    extSession.user.onboardingCompletedAt = extToken.onboardingCompletedAt ?? null;
    return session;
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(async () => ({
  providers: await buildProviders(),
  secret: process.env.NEXTAUTH_SECRET,
  // Auth.js 只会自动信任 Vercel 的域名；其他平台配置了 NEXTAUTH_URL 时以它为准
  trustHost: Boolean(
    process.env.NEXTAUTH_URL || process.env.AUTH_TRUST_HOST || process.env.VERCEL,
  ) || process.env.NODE_ENV !== 'production',
  basePath: '/api/auth',
  pages: {
    signIn: `/${routing.defaultLocale}/sign-in`,
    error: `/${routing.defaultLocale}/sign-in`,
  },
  callbacks: sharedCallbacks,
  events: {
    async signIn() {
      await storage.initializeRBAC();
    },
  },
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60,
  },
}));
