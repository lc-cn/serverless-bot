'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';

const keyOf = (botId: string) => `assistant-try:${botId}`;
const isPlanned = (botId: string) => {
  try {
    return localStorage.getItem(keyOf(botId)) !== null;
  } catch {
    return false;
  }
};
/** 刚连上一个账号，接下来要先响一次。null 是试完了 */
export const planTry = (botId: string, step: 'open' | null = 'open') => {
  try {
    if (step) localStorage.setItem(keyOf(botId), step);
    else localStorage.removeItem(keyOf(botId));
  } catch {
    // 不能存时就不试了
  }
};

/** 刚连好时先响一次：手机没开通知的话，以后到点也看不到 */
export function TryIt({ botId, platformName, chatLink, notes, onDone }: { botId: string; platformName: string; chatLink?: string; /** 能转通知给它了 */ notes: boolean; onDone: () => void }) {
  const t = useTranslations('Assistant.try');
  const [step, setStep] = useState<'ring' | 'notice' | null>(() => (isPlanned(botId) ? 'ring' : null));
  const [silent, setSilent] = useState(false);
  if (!step) return null;
  const finish = () => {
    planTry(botId, null);
    setStep(null);
    onDone();
  };
  const rang = () => {
    if (!notes) return finish();
    planTry(botId, null);
    setStep('notice');
  };
  if (step === 'notice') {
    return (
      <Card className="max-w-2xl gap-4 p-5">
        <div>
          <h2 className="text-base font-semibold">{t('noticeTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('notice')}</p>
        </div>
        <Phrase text={t('noticeExample')} />
        <div>
          <Button type="button" onClick={finish}>
            {t('noticeDone')}
          </Button>
        </div>
      </Card>
    );
  }
  return (
    <Card className="max-w-2xl gap-4 p-5">
      <div>
        <h2 className="text-base font-semibold">{t('title')}</h2>
        <p className="text-sm text-muted-foreground">{t('hint', { platform: platformName })}</p>
      </div>
      <Phrase text={t('say')} />
      {chatLink ? (
        <Button asChild variant="outline" className="w-fit max-sm:w-full">
          <a href={chatLink} target="_blank" rel="noopener noreferrer">
            {t('open', { platform: platformName })}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      ) : null}
      {silent ? (
        <div className="space-y-2 text-sm" role="status">
          <p className="font-medium">{t('silentTitle')}</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>{t('silentPhone', { platform: platformName })}</li>
            <li>{t('silentChat')}</li>
            <li>{t('silentNone')}</li>
          </ul>
          <p>{t('silentAgain')}</p>
        </div>
      ) : (
        <p className="text-sm font-medium">{t('ask')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={rang}>
          {t('rang')}
        </Button>
        {silent ? null : (
          <Button type="button" variant="outline" onClick={() => setSilent(true)}>
            {t('silent')}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={finish}>
          {t('skip')}
        </Button>
      </div>
      <p className="text-[13px] text-muted-foreground">{t('alarm')}</p>
    </Card>
  );
}

const Phrase = ({ text }: { text: string }) => (
  <div className="flex items-center gap-2">
    <p className="min-w-0 rounded-lg bg-muted px-3 py-2 text-sm break-words">{text}</p>
    <CopyButton text={text} />
  </div>
);
