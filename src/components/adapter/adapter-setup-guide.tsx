'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Lightbulb, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type {
  AdapterSetupGuideDefinition,
  SetupGuideBody,
} from '@/core/adapter-setup-guide';

const linkClass = 'text-primary underline underline-offset-2 hover:text-primary/90';

const codeInline = (chunks: React.ReactNode) => (
  <code className="rounded bg-muted px-2 py-1 text-xs">{chunks}</code>
);

/** portal 目标由 namespace 决定，与文案中 <portal> 标签一致 */
const PORTAL_BY_NS: Record<string, string> = {
  discord: 'https://discord.com/developers/applications',
  qq: 'https://q.qq.com',
  line: 'https://manager.line.biz/',
  onebot11: 'https://github.com/botuniverse/onebot-11',
  satori: 'https://satori.chat/zh-CN/introduction.html',
  milky: 'https://milky.ntqqrev.org/',
  wechat_mp: 'https://developers.weixin.qq.com/doc/offiaccount/Getting_Started/Overview.html',
};

function GuideStep({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="pl-1 marker:font-semibold marker:text-muted-foreground">
      <p className="font-medium">{title}</p>
      <div className="mt-1">{children}</div>
    </li>
  );
}

type GuideT = ReturnType<typeof useTranslations<'AdapterSetupGuide'>>;

/** 适配器定义的 messageKey 与 namespace 拼接，此处放宽 next-intl 路径类型 */
function keyNs(ns: string, suffix: string) {
  return `${ns}.${suffix}`;
}

function richPartsForNamespace(ns: string) {
  const portalHref = PORTAL_BY_NS[ns] ?? '#';
  return {
    code: codeInline,
    code1: codeInline,
    code2: codeInline,
    portal: (chunks: React.ReactNode) => (
      <a href={portalHref} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {chunks}
      </a>
    ),
    lead: (chunks: React.ReactNode) => <strong className="text-foreground">{chunks}</strong>,
  };
}

function StepBody({ ns, body, t }: { ns: string; body: SetupGuideBody; t: GuideT }) {
  const parts = richPartsForNamespace(ns);
  const k = (suffix: string) => keyNs(ns, suffix);
  const tStr = (suffix: string) => t(k(suffix) as 'telegram.step1Title');
  const tRich = (suffix: string) => t.rich(k(suffix) as 'telegram.step1Body', parts);

  if (body.kind === 'plain') {
    return <p className="text-sm text-muted-foreground">{tStr(body.messageKey)}</p>;
  }
  if (body.kind === 'rich') {
    return <p className="text-sm text-muted-foreground">{tRich(body.messageKey)}</p>;
  }
  if (body.kind === 'paragraphAndCodeBlock') {
    return (
      <>
        <p className="text-sm text-muted-foreground">{tStr(body.paragraphKey)}</p>
        <code className="mt-1 block rounded bg-muted px-2 py-1 text-xs">{tStr(body.codeBlockMessageKey)}</code>
      </>
    );
  }
  if (body.kind === 'paragraphAndList') {
    return (
      <>
        <p className="text-sm text-muted-foreground">{tStr(body.paragraphKey)}</p>
        <ul className="mt-1 ml-4 list-disc text-sm text-muted-foreground">
          {body.listItemKeys.map((itemKey) => (
            <li key={itemKey}>{tStr(itemKey)}</li>
          ))}
        </ul>
      </>
    );
  }
  return null;
}

function SetupGuidePanel({ guide, t }: { guide: AdapterSetupGuideDefinition; t: GuideT }) {
  const ns = guide.namespace;
  const sectionTitle = t(keyNs(ns, guide.sectionTitleKey) as 'telegram.getTokenTitle');

  return (
    <>
      <h3 className="font-semibold">{sectionTitle}</h3>
      <ol className="list-decimal space-y-4 pl-5">
        {guide.steps.map((step) => (
          <GuideStep key={`${ns}-${step.titleKey}`} title={t(keyNs(ns, step.titleKey) as 'telegram.step1Title')}>
            <StepBody ns={ns} body={step.body} t={t} />
          </GuideStep>
        ))}
      </ol>
      {guide.tipKey ? (
        <Alert>
          <Lightbulb className="h-4 w-4" />
          <AlertTitle className="sr-only">{t('tipScreenReader')}</AlertTitle>
          <AlertDescription>{t(keyNs(ns, guide.tipKey) as 'telegram.tip')}</AlertDescription>
        </Alert>
      ) : null}
      {guide.warns?.map((w, i) => (
        <Alert key={`${ns}-warn-${i}`} variant="warning">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <AlertTitle className="sr-only">{t('warnScreenReader')}</AlertTitle>
          <AlertDescription>
            <p className="font-medium">{t(keyNs(ns, w.titleKey) as 'qq.warnTitle')}</p>
            <ul className="mt-1 ml-4 list-disc">
              {w.listKeys.map((lk) => (
                <li key={lk}>{t(keyNs(ns, lk) as 'qq.warnPassive')}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ))}
    </>
  );
}

/** 某个平台的接入步骤 */
export function AdapterSetupGuide({ guide }: { guide: AdapterSetupGuideDefinition }) {
  const t = useTranslations('AdapterSetupGuide');
  return (
    <div className="space-y-4">
      <SetupGuidePanel guide={guide} t={t} />
    </div>
  );
}
