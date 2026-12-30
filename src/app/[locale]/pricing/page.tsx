import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowLeft, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { auth } from '@/lib/auth';
import { getSubjects } from '@/lib/billing/orders/buyer';
import { getPricing } from '@/lib/billing/pricing';
import { hasPermission } from '@/lib/persistence';
import type { ExtendedSession } from '@/types/auth';
import { BuyOptions } from './buy-options';

type Limits = Record<
  'maxBotsPerUser' | 'maxFlowsPerUser' | 'maxScheduledTasksPerUser' | 'aiRequestsPerMinutePerUser',
  number
>;

export async function generateMetadata() {
  return { title: (await getTranslations('Pricing'))('title') };
}

export default async function PricingPage() {
  const user = ((await auth()) as ExtendedSession | null)?.user;
  const isAdmin = hasPermission(user?.permissions ?? [], ['system:platform_settings']);
  const [t, locale, { free, paidTiers, models, salesOpen }] = await Promise.all([
    getTranslations('Pricing'),
    getLocale(),
    getPricing({ isAdmin }),
  ]);
  const selling = paidTiers.some((tier) => tier.skus.length > 0);
  const buyer = !user ? 'signedOut' : selling && (await getSubjects(user.id)).length === 0 ? 'notLinked' : 'ready';
  const n = (value: number) => value.toLocaleString(locale);
  const max = (value: number) => (value ? n(value) : t('unlimited'));
  const features = (limits: Limits, monthlyTokens: number, highlights: string[] = []) => (
    <ul className="space-y-2.5 text-sm">
      {[
        t('resources', {
          bots: max(limits.maxBotsPerUser),
          flows: max(limits.maxFlowsPerUser),
          tasks: max(limits.maxScheduledTasksPerUser),
        }),
        t('aiPerMinute', { count: max(limits.aiRequestsPerMinutePerUser) }),
        t('ownKey'),
        ...(monthlyTokens > 0 ? [t('builtInTokens', { tokens: n(monthlyTokens) })] : []),
        ...highlights,
      ].map((text) => (
        <li key={text} className="flex gap-2">
          <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          {text}
        </li>
      ))}
    </ul>
  );

  return (
    <main className="mx-auto min-h-screen max-w-5xl space-y-10 px-4 py-12">
      <Button variant="ghost" size="sm" asChild>
        <Link href="/billing">
          <ArrowLeft className="mr-1.5 size-4" />
          {t('back')}
        </Link>
      </Button>

      <div className="space-y-3 text-center">
        <h1 className="text-3xl font-bold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t(paidTiers.length > 0 ? 'description' : 'descriptionFreeOnly')}</p>
      </div>

      {selling && !salesOpen && <p className="text-center text-sm text-muted-foreground">{t('adminOnly')}</p>}

      <div className={paidTiers.length > 0 ? 'grid gap-6 md:grid-cols-2' : 'mx-auto max-w-md'}>
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle>{t('free')}</CardTitle>
            <CardDescription>{t('freeDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex-1">{features(free.limits, free.monthlyTokens)}</CardContent>
        </Card>

        {paidTiers.map((tier) => (
          <Card key={tier.code} className="flex flex-col border-primary/50">
            <CardHeader>
              <CardTitle>{tier.name}</CardTitle>
              <CardDescription>{tier.description || t('paidDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="flex-1">{features(tier.limits, tier.monthlyTokens, tier.highlights)}</CardContent>
            {tier.skus.length > 0 && (
              <CardFooter>
                <BuyOptions options={tier.skus} buyer={buyer} />
              </CardFooter>
            )}
          </Card>
        ))}
      </div>

      {models.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('modelsTitle')}</CardTitle>
            <CardDescription>{t('modelsDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            {models.map((m) => (
              <div key={m.id} className="space-y-1 rounded-lg border p-4">
                <p className="font-medium">{m.displayName}</p>
                {m.description && <p className="text-xs text-muted-foreground">{m.description}</p>}
                {m.requiresPaidPlan && <p className="text-xs text-muted-foreground">{t('paidOnly')}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </main>
  );
}
