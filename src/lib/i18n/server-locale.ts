import { cookies, headers } from 'next/headers';
import { localeFromRequestCookies } from '@/lib/i18n/catalog';
import { routing } from '@/i18n/routing';

/** 先看是哪种语言的页面发来的：浏览器语言和页面一致时 next-intl 不写 Cookie */
export async function getServerApiLocale(): Promise<string> {
  const referer = (await headers()).get('referer') ?? '';
  const page = URL.canParse(referer) ? new URL(referer).pathname.split('/')[1] : '';
  const found = routing.locales.find((locale) => locale === page);
  if (found) return found;
  const store = await cookies();
  return localeFromRequestCookies((name) => store.get(name)?.value);
}
