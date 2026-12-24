import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { RunLogEntry } from '@/lib/kv/run-log';

const TYPES = ['message', 'request', 'notice'] as const;

/** 收到的消息和处理结果，服务端和客户端组件都能用 */
export function RunLogList({ entries, showBot = false }: { entries: RunLogEntry[]; showBot?: boolean }) {
  const t = useTranslations('RunLog');
  const format = useFormatter();

  if (entries.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{t('empty')}</p>;
  }

  return (
    <ul className="divide-y divide-border">
      {entries.map((entry) => {
        const type = TYPES.find((x) => x === entry.type);
        return (
          <li key={`${entry.botId}-${entry.id}-${entry.timestamp}`} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <time dateTime={new Date(entry.timestamp).toISOString()}>
                {format.dateTime(entry.timestamp, { dateStyle: 'short', timeStyle: 'medium' })}
              </time>
              <span>{type ? t(`type.${type}`) : entry.type}</span>
              {showBot ? <span className="max-w-48 truncate">{entry.botName}</span> : null}
              {entry.sender ? <span className="max-w-48 truncate">{t('from', { id: entry.sender })}</span> : null}
            </div>
            {entry.text ? <p className="line-clamp-2 break-words text-sm">{entry.text}</p> : null}
            {entry.runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noMatch')}</p>
            ) : (
              entry.runs.map((run) => (
                <div key={run.flowId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <Badge variant={run.error ? 'destructive' : 'success'}>{t(run.error ? 'failed' : 'done')}</Badge>
                  <span className="min-w-0 break-words">{run.name ?? t('deletedFlow')}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('seconds', { value: format.number(run.duration / 1000, { maximumFractionDigits: 1 }) })}
                  </span>
                  {run.error ? <p className="w-full break-words text-destructive">{run.error}</p> : null}
                </div>
              ))
            )}
          </li>
        );
      })}
    </ul>
  );
}
