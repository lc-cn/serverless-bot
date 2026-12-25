import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { PageCrumb } from '@/components/layout/page-crumb';
import { PageHeader } from '@/components/ui/page';
import { Link } from '@/i18n/navigation';
import { requireAuth } from '@/lib/auth/permissions';
import { HELP, loadDoc } from '@/lib/help-docs';
import { cn } from '@/lib/shared/utils';
import { DocsMarkdown } from '../../../docs/docs-markdown';
import { headingId } from '../../../docs/heading-id';

/** 控制台里的使用帮助，和公开的 /docs/help 是同一份内容 */
export default async function HelpPage({ params }: { params: Promise<{ locale: string; segments?: string[] }> }) {
  await requireAuth();
  const { locale, segments = [] } = await params;
  setRequestLocale(locale);
  const topic = segments.length === 0 ? HELP[0] : HELP.find((key) => segments.length === 1 && key === segments[0]);
  const doc = topic && loadDoc(['help', topic], locale);
  if (!doc) notFound();
  const t = await getTranslations('Docs');
  const headings = [...doc.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
  const next = HELP[HELP.indexOf(topic) + 1];

  return (
    <div className="space-y-6">
      {segments.length > 0 ? <PageCrumb label={t(`help.${topic}.title`)} /> : null}
      <PageHeader title={t('title')} />
      <div className="grid items-start gap-4 lg:grid-cols-[13rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)] 2xl:grid-cols-[15rem_minmax(0,1fr)_18rem]">
        <nav aria-label={t('title')} className="lg:sticky lg:top-4">
          <Card className="p-2">
            <ul className="grid gap-1 max-lg:grid-cols-2">
              {HELP.map((key) => (
                <li key={key}>
                  <Link
                    href={`/help/${key}`}
                    aria-current={key === topic ? 'page' : undefined}
                    className={cn(
                      'flex min-h-11 items-center rounded-xl px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring',
                      key === topic ? 'bg-primary-soft font-medium text-brand' : 'hover:bg-muted',
                    )}
                  >
                    {t(`help.${key}.title`)}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </nav>
        <Card className="min-w-0 p-5 sm:p-8">
          <article className="mx-auto max-w-[46rem] 3xl:max-w-[54rem]">
            <DocsMarkdown content={doc.replaceAll('(/docs/help/', '(/help/')} />
          </article>
          {next ? (
            <Link href={`/help/${next}`} className="mt-6 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-brand underline-offset-4 hover:underline">
              {t('next', { title: t(`help.${next}.title`) })}
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          ) : null}
        </Card>
        {/* 宽屏右边放这一页的目录 */}
        {headings.length > 1 ? (
          <nav aria-label={t('onThisPage')} className="sticky top-4 max-2xl:hidden">
            <Card className="gap-1 p-4 text-sm">
              <h2 className="pb-1 font-semibold">{t('onThisPage')}</h2>
              <ul>
                {headings.map((heading) => (
                  <li key={heading}>
                    <a href={`#${headingId(heading)}`} className="block rounded-lg py-1.5 text-muted-foreground hover:text-brand focus-visible:outline-2 focus-visible:outline-ring">
                      {heading}
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          </nav>
        ) : null}
      </div>
    </div>
  );
}
