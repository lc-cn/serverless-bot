import { notFound } from 'next/navigation';
import Script from 'next/script';
import { Inter } from 'next/font/google';
import { hasLocale } from 'next-intl';
import { getMessages, getTranslations, setRequestLocale } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { AppProviders } from '@/components/providers';
import { cn } from '@/lib/shared/utils';

const fontSans = Inter({
  subsets: ['latin', 'latin-ext'],
  variable: '--font-dashboard',
  display: 'swap',
});

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return {
    title: t('title'),
    description: t('description'),
  };
}

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  setRequestLocale(locale);
  const messages = await getMessages();

  return (
    <html lang={locale} suppressHydrationWarning>
      <body className={cn(fontSans.variable, 'font-sans antialiased')}>
        <AppProviders locale={locale} messages={messages}>
          {children}
        </AppProviders>
        <Script
          src="https://ad.l2cl.link/sdk.js?id=oa_wwrftfszb7eu"
          strategy="afterInteractive"
        />
        <Script
          src={`https://track.l2cl.link/sdk.js?id=${encodeURIComponent(process.env.NEXT_PUBLIC_ONETRACK_PRODUCT_ID || process.env.ONETRACK_PRODUCT_ID || 'ot_80q16z8kyj9x')}`}
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}
