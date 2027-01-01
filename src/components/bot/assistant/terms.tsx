'use client';

import { useTranslations } from 'next-intl';

export type WhichAi = { model: string; vendor: string | null; managed: boolean } | null;

/** 用之前说清楚存什么、发给谁 */
export function Terms({ ai, platform, platformName }: { ai: WhichAi; platform: string; platformName: string }) {
  const t = useTranslations('Assistant.agree');
  const points = [
    t('stored'),
    !ai ? t('aiNone') : ai.managed ? t('aiManaged', { model: ai.model }) : t('ai', { model: ai.vendor ? `${ai.vendor} · ${ai.model}` : ai.model }),
    t('platform', { platform: platformName }),
    t('secrets'),
    ...(platform === 'qq' ? [t('qq')] : []),
  ];
  return (
    <ul className="list-disc space-y-2 pl-5 text-sm">
      {points.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}
