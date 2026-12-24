import NextAuth, { CredentialsSignin } from 'next-auth';
import type { NextAuthConfig, User as NextAuthUser } from 'next-auth';
import { cookies } from 'next/headers';
import { routing } from '@/i18n/routing';
import GitHub from 'next-auth/providers/github';
import Google from 'next-auth/providers/google';
import GitLab from 'next-auth/providers/gitlab';
import Credentials from 'next-auth/providers/credentials';
import { getUserPermissions, initializeRBAC, storage } from '@/lib/persistence';
import { allowPasskeyAttempt, allowPasswordLogin } from '@/lib/security/rate-limit';
import { getAuthSettings } from './auth-settings';
import { oauthLinkCookieName, verifyOAuthLink, type OauthProviderId } from './oauth-link-cookie';
import { getPlatformSettings } from '@/lib/platform-settings';
import { verifyPasskeyAssertionPayload, type AssertionInput } from '@/lib/webauthn/verify-login';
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

function normalizeGitlabBaseUrl(raw?: string): string {
  const fallback = 'https://gitlab.com';
  const t = raw?.trim();
  if (!t) return fallback;
  return t.replace(/\/+$/, '') || fallback;
}

function oauthProfileFields(provider: OauthProviderId, profile: Record<string, unknown>) {
  if (provider === 'google') {
    const externalId =
      profile.sub != null
        ? String(profile.sub)
        : profile.id != null
          ? String(profile.id)
          : undefined;
    const email = profile.email as string | undefined;
    return {
      externalId,
      displayName:
        (profile.name as string) ||
        (email ? email.split('@')[0] : undefined) ||
        'Google User',
      image: (profile.picture as string | undefined) || (profile.image as string | undefined),
      email,
      emailVerified: profile.email_verified === true,
    };
  }

  if (provider === 'profilehub') {
    // 组织管理员可以替成员填任意邮箱，没验证过的不保存
    const email = profile.email_verified === true ? (profile.email as string) : undefined;
    return {
      externalId: profile.sub ? String(profile.sub) : undefined,
      displayName: (profile.name as string) || email?.split('@')[0] || 'ProfileHub User',
      image: profile.picture as string | undefined,
      email,
      emailVerified: !!email,
    };
  }

  const externalId = profile.id != null ? String(profile.id) : undefined;
  if (provider === 'github') {
    return {
      externalId,
      displayName:
        (profile.name as string) || (profile.login as string) || 'GitHub User',
      image: (profile.avatar_url as string | undefined) || (profile.image as string | undefined),
      email: profile.email as string | undefined,
      // 由下方 fetchGithubProfile 补上
      emailVerified: profile.email_verified === true,
    };
  }
  return {
    externalId,
    displayName:
      (profile.name as string) ||
      (profile.username as string) ||
      (profile.login as string) ||
      'GitLab User',
    image: (profile.avatar_url as string | undefined) || (profile.image as string | undefined),
    email: profile.email as string | undefined,
    emailVerified: profile.confirmed_at != null,
  };
}

async function lookupUserByOAuthId(provider: OauthProviderId, externalId: string) {
  return storage.getUserByOAuthProvider(provider, externalId);
}

/** 默认实现不返回邮箱是否验证过，这里从邮箱列表里补上 */
async function fetchGithubProfile(accessToken: string | undefined) {
  const headers = { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'authjs' };
  const profile = await fetch('https://api.github.com/user', { headers }).then((r) => r.json());
  const res = await fetch('https://api.github.com/user/emails', { headers });
  if (res.ok) {
    const emails = (await res.json()) as { email: string; primary: boolean; verified: boolean }[];
    const match = profile.email
      ? emails.find((e) => e.email === profile.email)
      : (emails.find((e) => e.primary) ?? emails[0]);
    profile.email ??= match?.email;
    profile.email_verified = match?.verified === true;
  }
  return profile;
}

async function handleOAuthAccountSignIn(
  provider: OauthProviderId,
  args: { user: NextAuthUser; profile: unknown },
): Promise<boolean> {
  await initializeRBAC();
  const settings = await getAuthSettings();
  const cfg = settings.providers[provider];
  if (!cfg.enabled) return false;

  const dbCreds = !!(cfg.clientId?.trim() && cfg.clientSecret?.trim());
  if (!dbCreds) return false;

  const raw = (args.profile || {}) as Record<string, unknown>;
  const p = oauthProfileFields(provider, raw);
  if (!p.externalId) return false;

  const cookieStore = await cookies();
  const linkCookie = oauthLinkCookieName(provider);
  let linkUid = verifyOAuthLink(provider, cookieStore.get(linkCookie)?.value);
  // 上次绑定没做完、又换了人登录时，不能绑到之前那个账号上
  if (linkUid && (await auth())?.user?.id !== linkUid) linkUid = null;
  cookieStore.delete(linkCookie);

  let existingUser = await lookupUserByOAuthId(provider, p.externalId);

  if (!existingUser && linkUid) {
    if (!cfg.allowBind) return false;
    const target = await storage.getUser(linkUid);
    if (!target?.isActive) return false;
    const dup = await storage.getOAuthAccount(provider, p.externalId);
    if (dup && dup.userId !== linkUid) return false;
    if (dup) {
      existingUser = await storage.getUser(dup.userId);
    }
    if (!existingUser) {
      await storage.linkOAuthAccount({
        userId: linkUid,
        provider,
        providerAccountId: p.externalId,
        email: p.email,
      });
      existingUser = await storage.getUser(linkUid);
    }
  }

  // 管理员在后台创建的账号没有任何登录方式，只能靠已验证的邮箱匹配首次登录
  // 自建 GitLab 可以关闭邮箱验证，不作为依据；ProfileHub 约定只用 sub 识别用户
  const trusted =
    provider === 'gitlab'
      ? normalizeGitlabBaseUrl(settings.providers.gitlab.baseUrl) === 'https://gitlab.com'
      : provider !== 'profilehub';
  if (!existingUser && p.email && p.emailVerified && trusted) {
    const invited = await storage.getUserByEmail(p.email);
    // MySQL 的排序规则会把带重音的字符当成相同，这里再比一次
    const sameEmail = invited?.email?.toLowerCase() === p.email.toLowerCase();
    if (invited && sameEmail && (await storage.isUnclaimedAccount(invited.id))) {
      await storage.linkOAuthAccount({
        userId: invited.id,
        provider,
        providerAccountId: p.externalId,
        email: p.email,
      });
      existingUser = invited;
    }
  }

  if (!existingUser) {
    if (!settings.registrationEnabled || !cfg.allowSignup) return false;
    // 邮箱已有账号时不自动合并：先用原方式登录，再到个人资料里绑定
    if (p.email && (await storage.getUserByEmail(p.email))) return false;
    existingUser = await storage.createUser({
      name: p.displayName,
      email: p.email,
      emailVerified: p.email && p.emailVerified ? new Date().toISOString() : undefined,
      image: p.image,
      oauthLinks: [{ provider, providerAccountId: p.externalId, email: p.email }],
      roleIds: [SYSTEM_ROLES.MEMBER.id],
      isActive: true,
    });
  }

  if (!existingUser?.isActive) return false;

  await storage.updateUser(existingUser.id, {
    lastLoginAt: new Date().toISOString(),
    image: p.image,
    name: p.displayName || existingUser.name,
  });

  const ext = args.user as ExtendedJWT;
  ext.id = existingUser.id;
  ext.roleIds = existingUser.roleIds;
  ext.permissions = await getUserPermissions(existingUser.id);
  // 会话里只放本站保存的邮箱，没验证过的不带进来
  args.user.email = existingUser.email ?? null;

  return true;
}

class RateLimitedSignin extends CredentialsSignin {
  code = 'rate_limited';
}

/** 密码 / Passkey（不依赖 OAuth 应用配置） */
const coreProviders: NextAuthConfig['providers'] = [
  Credentials({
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
      if (!u) return null;
      await storage.updateUser(u.id, { lastLoginAt: new Date().toISOString() });
      return userToAuthUser(u);
    },
  }),
  Credentials({
    id: 'passkey',
    name: 'Passkey',
    credentials: {
      payload: { label: 'Payload', type: 'text' },
    },
    async authorize(credentials, request) {
      if (!(await allowPasskeyAttempt(request.headers))) throw new RateLimitedSignin();
      await initializeRBAC();
      const settings = await getAuthSettings();
      if (!settings.providers.passkey.enabled) return null;
      let assertion: unknown;
      try {
        assertion = JSON.parse(String(credentials?.payload || ''));
      } catch {
        return null;
      }
      const u = await verifyPasskeyAssertionPayload(assertion as AssertionInput & Record<string, unknown>);
      if (!u) return null;
      await storage.updateUser(u.id, { lastLoginAt: new Date().toISOString() });
      return userToAuthUser(u);
    },
  }),
];

async function buildProviders(): Promise<NextAuthConfig['providers']> {
  const providers: NextAuthConfig['providers'] = [];
  try {
    const settings = await getAuthSettings();
    const ghCid = settings.providers.github.clientId?.trim();
    const ghSec = settings.providers.github.clientSecret?.trim();
    if (ghCid && ghSec) {
      providers.push(
        GitHub({
          clientId: ghCid,
          clientSecret: ghSec,
          userinfo: {
            url: 'https://api.github.com/user',
            request: ({ tokens }: { tokens: { access_token?: string } }) =>
              fetchGithubProfile(tokens.access_token),
          },
        })
      );
    }

    const goCid = settings.providers.google.clientId?.trim();
    const goSec = settings.providers.google.clientSecret?.trim();
    if (goCid && goSec) {
      providers.push(Google({ clientId: goCid, clientSecret: goSec }));
    }

    const glCid = settings.providers.gitlab.clientId?.trim();
    const glSec = settings.providers.gitlab.clientSecret?.trim();
    if (glCid && glSec) {
      const baseUrl = normalizeGitlabBaseUrl(settings.providers.gitlab.baseUrl);
      providers.push(GitLab({ clientId: glCid, clientSecret: glSec, baseUrl }));
    }

    const ph = settings.providers.profilehub;
    if (ph.clientId?.trim() && ph.clientSecret?.trim() && ph.baseUrl?.trim()) {
      providers.push({
        id: 'profilehub',
        name: 'ProfileHub',
        type: 'oidc',
        issuer: ph.baseUrl.trim(),
        clientId: ph.clientId.trim(),
        clientSecret: ph.clientSecret.trim(),
        authorization: { params: { scope: 'openid profile email' } },
        checks: ['pkce', 'state', 'nonce'],
      });
    }
  } catch (e) {
    console.warn('[auth] 无法从数据库加载 OAuth 配置，已跳过第三方登录：', e);
  }
  providers.push(...coreProviders);
  return providers;
}

const sharedCallbacks: NextAuthConfig['callbacks'] = {
  async signIn({ user, account, profile }) {
    if (account?.provider === 'github') {
      return handleOAuthAccountSignIn('github', { user, profile });
    }
    if (account?.provider === 'google') {
      return handleOAuthAccountSignIn('google', { user, profile });
    }
    if (account?.provider === 'gitlab') {
      return handleOAuthAccountSignIn('gitlab', { user, profile });
    }
    if (account?.provider === 'profilehub') {
      return handleOAuthAccountSignIn('profilehub', { user, profile });
    }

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
