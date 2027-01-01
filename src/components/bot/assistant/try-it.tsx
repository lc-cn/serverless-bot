'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { getJson } from '@/lib/http/get-json';

const keyOf = (botId: string) => `assistant-try:${botId}`;
const read = (botId: string) => {
  try {
    return localStorage.getItem(keyOf(botId));
  } catch {
    return null;
  }
};
const write = (botId: string, step: 'open' | 'done') => {
  try {
    localStorage.setItem(keyOf(botId), step);
  } catch {
    // 不能存时只是下次还会看到
  }
};

/** 刚连好时先响一次：手机没开通知的话，以后到点也看不到。试过或者早就在用的不再出现 */
export function TryIt({ botId, url, platformName, chatLink, notes, onDone }: { botId: string; url: string; platformName: string; chatLink?: string; /** 能转通知给它了 */ notes: boolean; onDone: () => void }) {
  const t = useTranslations('Assistant.try');
  const [shown, setShown] = useState(false);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    const step = read(botId);
    if (step === 'done') return;
    let gone = false;
    void (async () => {
      // 手机上去聊天软件再回来，页面可能重新打开过，这时已经有一条了
      const fresh = step === 'open' || (await getJson<{ total: number }>(`${url}/items?kind=todo`, '').then((x) => x.total === 0, () => false));
      if (gone || !fresh) return;
      write(botId, 'open');
      setShown(true);
    })();
    return () => {
      gone = true;
    };
  }, [botId, url]);
  if (!shown) return null;
  const finish = () => {
    write(botId, 'done');
    setShown(false);
    onDone();
  };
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
        <Button type="button" onClick={finish}>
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
      {notes ? (
        <div className="space-y-2 border-t border-border pt-4">
          <p className="text-sm">{t('notice')}</p>
          <Phrase text={t('noticeExample')} />
        </div>
      ) : null}
    </Card>
  );
}

const Phrase = ({ text }: { text: string }) => (
  <div className="flex items-center gap-2">
    <p className="min-w-0 rounded-lg bg-muted px-3 py-2 text-sm break-words">{text}</p>
    <CopyButton text={text} />
  </div>
);
