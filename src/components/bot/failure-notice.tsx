import { useTranslations } from 'next-intl';
import { modelErrorKind } from '@/lib/bots/model-error';

/** 出错的原因：能看懂的一句话，原文收起来 */
export function FailureText({ error }: { error: string }) {
  const t = useTranslations('FailureNotice');
  const kind = modelErrorKind(error);
  return (
    <div className="space-y-1 text-[13px]">
      <p>{t(`hint.${kind ?? 'other'}`)}</p>
      <details>
        <summary className="w-fit cursor-pointer text-muted-foreground">{t('raw')}</summary>
        <p className="mt-1 break-words rounded-lg bg-muted px-3 py-2 font-mono text-xs">{error}</p>
      </details>
    </div>
  );
}
