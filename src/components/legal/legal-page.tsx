import { ArrowLeft } from 'lucide-react';
import { getLocale, getTranslations } from 'next-intl/server';
import { DocsMarkdown } from '@/app/[locale]/docs/docs-markdown';
import { Link } from '@/i18n/navigation';
import { getBillingSettings } from '@/lib/billing/billing-settings';
import { loadLegal } from '@/lib/legal-docs';
import type { LegalPage as Page } from '@/lib/legal-pages';
import { LegalLinks } from './legal-links';

export async function LegalPage({ page }: { page: Page }) {
  const [t, locale, { contact, graceDays }] = await Promise.all([getTranslations('Legal'), getLocale(), getBillingSettings()]);
  return (
    <main className="auth-shell min-h-screen bg-background">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <Link href="/" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          {t('home')}
        </Link>
        <article className="break-words rounded-lg border border-border bg-card p-5 shadow-surface-xs sm:p-8">
          <DocsMarkdown content={loadLegal(page, locale, { contact: contact || t('defaultContact'), graceDays })} />
        </article>
        <p className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
          <LegalLinks />
        </p>
      </div>
    </main>
  );
}
