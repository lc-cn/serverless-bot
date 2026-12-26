import { routing } from '@/i18n/routing';

/** 登录后回到哪一页：只认本站的地址，去掉语言前缀（跳转时会按当前语言再加上） */
export function pageAfterSignIn(callbackUrl: string | null): string {
  // 浏览器把反斜杠当成斜杠，“/\\别的网站”也会跳出去
  if (!callbackUrl || !/^\/(?![/\\])/.test(callbackUrl)) return '/dashboard';
  if (!URL.canParse(callbackUrl, 'http://localhost')) return '/dashboard';
  const url = new URL(callbackUrl, 'http://localhost');
  if (url.origin !== 'http://localhost') return '/dashboard';
  const path = url.pathname.replace(new RegExp(`^/(${routing.locales.join('|')})(?=/|$)`), '');
  return /^\/(?!\/)./.test(path) ? path + url.search : '/dashboard';
}
