import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { modelErrorKind } from '@/lib/bots/model-error';
import { troubleOf } from '@/lib/notices/send-errors';
import { wechatMpErrorKind } from '@/lib/bots/wechat-mp-error';

/** 出错的原因：能看懂的一句话，原文收起来 */
export function FailureText({ error, href }: { error: string; /** 机器人的回复页，模型出错时可以去那里改 */ href?: string }) {
  const t = useTranslations('FailureNotice');
  const kind = modelErrorKind(error);
  const wechat = wechatMpErrorKind(error);
  // 流程里“查我的系统”那一步
  const url = /Step 'call_api' failed/.test(error) ? (/failed: HTTP \d/.test(error) ? 'urlStatus' : 'url') : null;
  return (
    <div className="space-y-1 text-[13px]">
      <p>{wechat ? t(`hint.${wechat.kind}`, { ip: wechat.ip }) : t(`hint.${kind ?? url ?? (troubleOf(error) === 'blocked' ? 'blocked' : 'other')}`)}</p>
      {href && kind && kind !== 'busy' ? (
        <Link
          href={href}
          onClick={() => setTimeout(() => document.getElementById('usual-reply')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100)}
          className="inline-block font-medium text-brand underline-offset-4 hover:underline">
          {t('fix')}
        </Link>
      ) : null}
      <details>
        <summary className="w-fit cursor-pointer text-muted-foreground">{t('raw')}</summary>
        <p className="mt-1 break-words rounded-lg bg-muted px-3 py-2 font-mono text-xs">{error}</p>
      </details>
    </div>
  );
}
