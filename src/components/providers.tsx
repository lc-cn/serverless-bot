'use client';

import { ThemeProvider } from 'next-themes';
import { SessionProvider } from 'next-auth/react';
import { ConsoleUiI18nProvider } from '@zhin.js/ui';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { AppToaster } from '@/components/ui/toaster';
import { OneTrackBridge } from '@/components/analytics/onetrack-bridge';
import { APP_TIME_ZONE } from '@/i18n/constants';

export function AppProviders({
  children,
  locale,
  messages,
}: {
  children: React.ReactNode;
  locale: string;
  messages: AbstractIntlMessages;
}) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <SessionProvider basePath="/api/auth">
        <NextIntlClientProvider locale={locale} messages={messages} timeZone={APP_TIME_ZONE}>
          <ConsoleUiI18nProvider locale={locale}>
            <OneTrackBridge />
            {children}
            <AppToaster />
          </ConsoleUiI18nProvider>
        </NextIntlClientProvider>
      </SessionProvider>
    </ThemeProvider>
  );
}
