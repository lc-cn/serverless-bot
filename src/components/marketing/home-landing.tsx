import { getTranslations } from 'next-intl/server';
import { AlarmClock, BellRing, BookOpenText, HeartHandshake, PanelsTopLeft, UserRound, Users } from 'lucide-react';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { LegalLinks } from '@/components/legal/legal-links';
import { BrandMark } from '@/components/ui/brand-mark';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { getSponsorPublicPayload } from '@/lib/sponsor-config';
import { cn } from '@/lib/shared/utils';

const FEATURES = [
  ['answer', BookOpenText],
  ['groups', Users],
  ['auto', BellRing],
  ['assistant', AlarmClock],
  ['human', UserRound],
  ['web', PanelsTopLeft],
] as const;
const STEPS = ['connect', 'reply', 'try'] as const;
const FAQ = ['code', 'cost', 'wechat', 'data'] as const;

function Bubble({ own = false, children }: { own?: boolean; children: React.ReactNode }) {
  return (
    <p
      className={cn(
        'w-fit max-w-[85%] rounded-xl px-3 py-2 text-sm',
        own ? 'ml-auto border border-primary-line bg-primary-soft' : 'border border-border bg-muted',
      )}
    >
      {children}
    </p>
  );
}

export async function HomeLanding({ registrationEnabled }: { registrationEnabled: boolean }) {
  const [t, ts] = await Promise.all([getTranslations('HomePage'), getTranslations('Sponsor')]);
  const sponsor = getSponsorPublicPayload();
  // 注册和登录都走 ProfileHub，是同一个入口
  const primary = { href: '/sign-in', label: t(registrationEnabled ? 'ctaSignUp' : 'ctaSignIn') } as const;

  return (
    <div className="auth-shell min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex min-h-14 max-w-6xl items-center gap-2 px-4">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 text-sm font-semibold sm:text-base">
            <BrandMark />
            <span className="leading-tight max-[359px]:sr-only">{t('title')}</span>
          </span>
          <span className="max-sm:hidden">
            <ThemeSwitcher />
          </span>
          <LanguageSwitcher />
          <Button asChild size="sm">
            <Link
              href={primary.href}
              data-onetrack-event="cta_click"
              data-onetrack-props={JSON.stringify({ cta_id: 'header_auth', section: 'header', target: primary.href })}
            >
              {primary.label}
            </Link>
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-16 px-4 py-12 sm:space-y-20 sm:py-16">
        <section className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <div className="space-y-5">
            <h1 className="text-hero text-balance break-keep">{t('heroTitle')}</h1>
            <p className="text-hero-sub max-w-xl">{t('heroSubtitle')}</p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Button asChild size="lg">
                <Link
                  href={primary.href}
                  data-onetrack-event="cta_click"
                  data-onetrack-props={JSON.stringify({ cta_id: 'hero_primary', section: 'hero', target: primary.href })}
                >
                  {primary.label}
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link
                  href="/docs"
                  data-onetrack-event="cta_click"
                  data-onetrack-props={JSON.stringify({ cta_id: 'hero_docs', section: 'hero', target: '/docs' })}
                >
                  {t('ctaDocs')}
                </Link>
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{t(registrationEnabled ? 'heroNote' : 'closed')}</p>
          </div>
          <Card className="mx-auto w-full max-w-md lg:mr-0" role="group" aria-label={t('demo.label')}>
            <p className="border-b border-border px-4 py-3 text-sm font-medium">{t('demo.bot')}</p>
            <CardContent className="space-y-3 p-4">
              <Bubble>{t('demo.q1')}</Bubble>
              <Bubble own>{t('demo.a1')}</Bubble>
              <Bubble>{t('demo.q2')}</Bubble>
              <Bubble own>{t('demo.a2')}</Bubble>
              <p className="text-center text-xs text-muted-foreground">{t('demo.human')}</p>
              <Bubble own>{t('demo.a3')}</Bubble>
            </CardContent>
          </Card>
        </section>

        <section className="space-y-8">
          <h2 className="text-2xl font-bold sm:text-3xl">{t('featuresTitle')}</h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(([key, Icon]) => (
              <li key={key}>
                <Card className="h-full gap-3 p-5">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-primary-soft text-brand" aria-hidden>
                    <Icon className="size-5" />
                  </span>
                  <h3 className="font-semibold">{t(`features.${key}.title`)}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{t(`features.${key}.desc`)}</p>
                </Card>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-8">
          <h2 className="text-2xl font-bold sm:text-3xl">{t('stepsTitle')}</h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map((key, i) => (
              <li key={key}>
                <Card className="h-full gap-3 p-5">
                  <span className="flex size-8 items-center justify-center rounded-full bg-primary-soft text-sm font-semibold text-brand" aria-hidden>
                    {i + 1}
                  </span>
                  <h3 className="font-semibold">{t(`steps.${key}.title`)}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{t(`steps.${key}.desc`)}</p>
                </Card>
              </li>
            ))}
          </ol>
        </section>

        <section className="grid gap-6 lg:grid-cols-[1fr_2fr]">
          <div className="space-y-3">
            <h2 className="text-2xl font-bold sm:text-3xl">{t('faqTitle')}</h2>
            <Link href="/docs" className="inline-block text-sm text-primary underline-offset-4 hover:underline">
              {t('moreFaq')}
            </Link>
          </div>
          <dl className="divide-y divide-border">
            {FAQ.map((key) => (
              <div key={key} className="space-y-1.5 py-4 first:pt-0">
                <dt className="font-medium">{t(`faq.${key}.q`)}</dt>
                <dd className="text-sm leading-relaxed text-muted-foreground">{t(`faq.${key}.a`)}</dd>
              </div>
            ))}
          </dl>
        </section>

        {registrationEnabled ? (
          <section className="flex flex-wrap items-center justify-between gap-6 rounded-[18px] border border-primary-line bg-primary-soft p-6 sm:p-10">
            <h2 className="text-xl font-bold sm:text-2xl">{t('ctaBandTitle')}</h2>
            <Button asChild size="lg">
              <Link
                href={primary.href}
                data-onetrack-event="cta_click"
                data-onetrack-props={JSON.stringify({ cta_id: 'band_primary', section: 'cta_band', target: primary.href })}
              >
                {primary.label}
              </Link>
            </Button>
          </section>
        ) : null}
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-8 text-sm text-muted-foreground">
          <p>{t('footerTagline')}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Link href="/docs" className="hover:text-foreground hover:underline">
              {t('ctaDocs')}
            </Link>
            <LegalLinks />
            {sponsor.enabled
              ? sponsor.links.map((item) => (
                  <a
                    key={item.url}
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={ts('openInNewTabAria')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground hover:underline"
                  >
                    <HeartHandshake className="size-4" aria-hidden />
                    {item.label ?? ts('supportProject')}
                  </a>
                ))
              : null}
          </div>
        </div>
      </footer>
    </div>
  );
}
