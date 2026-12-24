'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { AdapterSetupGuideDefinition } from '@/core/adapter-setup-guide';
import type { AdapterInfo, FormField } from '@/core/adapter';
import { cn } from '@/lib/shared/utils';
import { ConnectStep } from './connect-step';
import { ReplyStep } from './reply-step';
import { TryStep } from './try-step';

export type QuickStartBot = { id: string; name: string; platform: string; enabled: boolean };
export type QuickStartPlatform = AdapterInfo & {
  fields: FormField[];
  guide: AdapterSetupGuideDefinition | null;
};
export type QuickStartVendor = { id: string; label: string; baseUrl: string };

const STEPS = ['connect', 'reply', 'try'] as const;

export function QuickStart({
  platforms,
  bots: initialBots,
  models,
  vendors,
  canCreate,
  canUseAi,
}: {
  platforms: QuickStartPlatform[];
  bots: QuickStartBot[];
  models: { id: string; name: string }[];
  vendors: QuickStartVendor[];
  canCreate: boolean;
  canUseAi: boolean;
}) {
  const t = useTranslations('Onboarding');
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [bots, setBots] = useState(initialBots);
  const [bot, setBot] = useState<QuickStartBot | null>(null);
  const [sample, setSample] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [leaveFailed, setLeaveFailed] = useState(false);

  /** 记下已经看过引导，之后登录不再自动进来 */
  const complete = () => fetch('/api/onboarding/complete', { method: 'POST' });

  const leave = async () => {
    setLeaving(true);
    setLeaveFailed(false);
    const res = await complete().catch(() => null);
    if (res?.ok) {
      router.push('/dashboard');
      return;
    }
    setLeaving(false);
    setLeaveFailed(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        {step < 2 ? (
          <Button type="button" variant="outline" disabled={leaving} onClick={leave}>
            {t('skip')}
          </Button>
        ) : null}
      </div>
      {leaveFailed ? <p className="text-sm text-destructive">{t('leaveFailed')}</p> : null}

      <ol className="flex gap-2 sm:gap-4">
        {STEPS.map((key, i) => (
          <li
            key={key}
            aria-current={i === step ? 'step' : undefined}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 border-t-2 pt-2 text-xs sm:text-sm',
              i <= step ? 'border-primary font-medium' : 'text-muted-foreground',
            )}
          >
            {i < step ? <Check className="size-4 shrink-0" aria-hidden /> : <span>{i + 1}.</span>}
            <span className="truncate">{t(`steps.${key}`)}</span>
          </li>
        ))}
      </ol>

      <Card>
        <CardHeader>
          <CardTitle>{t(`${STEPS[step]}.title`)}</CardTitle>
        </CardHeader>
        <CardContent>
          {!canCreate ? (
            <p className="text-sm text-muted-foreground">{t('readOnly')}</p>
          ) : step === 0 ? (
            <ConnectStep
              platforms={platforms}
              bots={bots}
              bot={bot}
              onBot={setBot}
              onCreated={(created) => {
                setBots((list) => [...list, created]);
                setBot(created);
              }}
              onNext={() => setStep(1)}
            />
          ) : step === 1 && bot ? (
            <ReplyStep
              bot={bot}
              models={models}
              vendors={vendors}
              canUseAi={canUseAi}
              onBack={() => setStep(0)}
              onDone={(text) => {
                setSample(text);
                setStep(2);
                // 已经能用了，中途关掉页面也不必重来；失败时最后一步会再记一次
                void complete().catch(() => undefined);
              }}
            />
          ) : bot ? (
            <TryStep bot={bot} sample={sample} leaving={leaving} onFinish={leave} />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
