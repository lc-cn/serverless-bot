import { Link } from '@/i18n/navigation';
import { EMBEDDED_DOCS } from '@/generated/embedded-files';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { DocsMarkdown } from '../docs-markdown';

const SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

interface Props {
  params: Promise<{ locale: string; segments?: string[] }>;
}

const HELP = ['getting-started', 'replies', 'daily-use', 'faq'] as const;
const DEVELOPER = [
  ['deployment', '/docs/runbook/deployment'],
  ['server', '/docs/runbook/server'],
  ['cloudflare', '/docs/runbook/cloudflare'],
  ['chainedFlows', '/docs/guides/chained-flows'],
  ['discord', '/docs/reference/discord/README'],
  ['audit', '/docs/runbook/audit-internal'],
] as const;

async function DocsHub() {
  const t = await getTranslations('Docs');
  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl space-y-10 px-4 py-12">
        <header className="space-y-3">
          <Link href="/" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
            <ArrowLeft className="size-4" aria-hidden />
            {t('home')}
          </Link>
          <h1 className="text-3xl font-bold">{t('title')}</h1>
        </header>
        <ul className="grid gap-3 sm:grid-cols-2">
          {HELP.map((key) => (
            <li key={key}>
              <Link
                href={`/docs/help/${key}`}
                className="block h-full rounded-lg border border-border bg-card p-4 transition-shadow hover:shadow-surface-sm"
              >
                <span className="font-semibold">{t(`help.${key}.title`)}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{t(`help.${key}.desc`)}</span>
              </Link>
            </li>
          ))}
        </ul>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t('developerTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('developerHint')}</p>
          <ul className="space-y-2 text-sm">
            {DEVELOPER.map(([key, href]) => (
              <li key={key}>
                <Link href={href} className="text-primary hover:underline">
                  {t(`developer.${key}`)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

function loadDoc(segments: string[], locale: string): string | null {
  if (!segments.length || !segments.every((s) => SEGMENT_RE.test(s))) {
    return null;
  }
  // 使用帮助每种语言一份
  const slug = (segments[0] === 'help' ? ['help', locale, ...segments.slice(1)] : segments).join('/');
  for (const candidate of [slug, `${slug}/README`]) {
    const file = `${candidate}.md`;
    if (Object.hasOwn(EMBEDDED_DOCS, file)) {
      return EMBEDDED_DOCS[file];
    }
  }
  return null;
}

export default async function DocsPage({ params }: Props) {
  const { locale, segments: raw } = await params;
  setRequestLocale(locale);
  const segments = raw?.filter(Boolean) ?? [];

  if (segments.length === 0) {
    return <DocsHub />;
  }

  const doc = loadDoc(segments, locale);
  const t = await getTranslations('Docs');
  if (!doc) {
    notFound();
  }

  const index = segments[0] === 'help' ? HELP.findIndex((key) => key === segments[1]) : -1;
  const next = index >= 0 ? HELP[index + 1] : undefined;

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <Link href="/docs" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          {t('title')}
        </Link>
        <article className="rounded-lg border border-border bg-card p-5 shadow-surface-xs sm:p-8">
          <DocsMarkdown content={doc} />
        </article>
        {next ? (
          <p className="text-right text-sm">
            <Link href={`/docs/help/${next}`} className="text-primary hover:underline">
              {t('next', { title: t(`help.${next}.title`) })}
            </Link>
          </p>
        ) : null}
      </div>
    </main>
  );
}
