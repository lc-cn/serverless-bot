import createIntlMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { routing } from '@/i18n/routing';
import { jsonApiError } from '@/lib/http/api-wire-error';
import { localeFromRequestCookies, pickMessage } from '@/lib/i18n/catalog';

const handleI18nRouting = createIntlMiddleware(routing);

function stripLocalePathname(
  pathname: string,
): { locale: string; pathWithoutLocale: string } | null {
  for (const locale of routing.locales) {
    const prefix = `/${locale}`;
    if (pathname === prefix) {
      return { locale, pathWithoutLocale: '/' };
    }
    if (pathname.startsWith(`${prefix}/`)) {
      const rest = pathname.slice(prefix.length) || '/';
      return { locale, pathWithoutLocale: rest };
    }
  }
  return null;
}

function withLocalePath(locale: string, path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  return `/${locale}${p === '/' ? '' : p}`;
}

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 允许匿名访问的路径（各路由自行鉴权） */
function isPublicPath(pathWithoutLocale: string): boolean {
  if (pathWithoutLocale === '/' || pathWithoutLocale === '/favicon.ico') return true;
  if (matchesPathPrefix(pathWithoutLocale, '/docs')) return true;
  const publicPrefixes = [
    '/sign-in',
    '/sign-up',
    '/install',
    '/upgrade',
    '/api/install',
    '/api/health',
    '/api/auth',
    '/api/webhook',
    '/api/webchat',
    '/api/accesshub',
    '/api/internal/flow-queue',
    '/api/internal/cron',
    '/api/internal/web-chat-domains',
    '/_next',
  ] as const;
  return publicPrefixes.some((p) => matchesPathPrefix(pathWithoutLocale, p));
}

function hasSessionCookie(request: NextRequest): boolean {
  const candidates = [
    '__Secure-authjs.session-token',
    'authjs.session-token',
    '__Secure-next-auth.session-token',
    'next-auth.session-token',
  ];
  for (const name of candidates) {
    if (request.cookies.get(name)?.value) return true;
    if (request.cookies.get(`${name}.0`)?.value) return true;
  }
  return false;
}

/** API 路由无语言前缀，next-intl 不处理它们 */
function proxyApi(request: NextRequest, pathname: string): NextResponse {
  if (isPublicPath(pathname) || hasSessionCookie(request)) return NextResponse.next();
  const loc = localeFromRequestCookies((n) => request.cookies.get(n)?.value);
  return jsonApiError(401, 'UNAUTHORIZED', pickMessage(loc, 'Api.unauthorized'));
}

/**
 * 语言路由 + 登录 Cookie 预检（真正的鉴权在页面和 API 里）。
 *
 * 这里不能连数据库：OpenNext 打包 Node 版 proxy 时不支持带外部 ESM 依赖（libSQL 等）的模块。
 * 是否已安装由页面调用 `requireInstalled()` 判断。
 */
function attachClickIdCookie(request: NextRequest, response: NextResponse): NextResponse {
  const clickId = request.nextUrl.searchParams.get('click_id')?.trim();
  if (clickId && /^[a-zA-Z0-9_-]{8,128}$/.test(clickId)) {
    response.cookies.set('onead_click_id', clickId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
  }
  return response;
}

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/api/')) {
    return proxyApi(request, pathname);
  }

  // 访客打开的聊天页，地址里不带语言
  if (/^\/chat\/[^/]+$/.test(pathname)) return NextResponse.next();

  const intlResponse = handleI18nRouting(request);
  if (intlResponse.headers.get('location')) {
    return attachClickIdCookie(request, intlResponse);
  }

  const stripped = stripLocalePathname(pathname);
  const locale = stripped?.locale ?? routing.defaultLocale;

  if (isPublicPath(stripped?.pathWithoutLocale ?? pathname) || hasSessionCookie(request)) {
    return attachClickIdCookie(request, intlResponse);
  }

  const signInUrl = new URL(withLocalePath(locale, '/sign-in'), request.url);
  signInUrl.searchParams.set('callbackUrl', pathname + request.nextUrl.search);
  return NextResponse.redirect(signInUrl);
}

export const config = {
  matcher: ['/((?!_next|_vercel|_next/static|_next/image|.*\\..*).*)'],
};
