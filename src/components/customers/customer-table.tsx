import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { ShortTime } from '@/components/ui/short-time';
import { PeerAvatar } from '@/components/bot/peer-avatar';
import { PlatformMark } from '@/components/bot/platform-mark';
import { Link } from '@/i18n/navigation';
import { FIELD_KEYS } from '@/lib/customers/fields';
import type { CustomerRow } from '@/lib/customers/list';

const COLUMNS = 'pad:grid pad:grid-cols-[minmax(12rem,1.1fr)_minmax(0,2fr)_minmax(0,1.3fr)_5rem] pad:gap-4';
const isKnown = (key: string): key is (typeof FIELD_KEYS)[number] => FIELD_KEYS.some((x) => x === key);

/** 一行一位客户，点开就是和他的聊天。手机上每位叠成一块 */
export function CustomerTable({ rows, manyBots }: { rows: CustomerRow[]; manyBots: boolean }) {
  const t = useTranslations('Customers');
  const field = useTranslations('Customer.field');
  return (
    <div>
      <div className={`hidden border-b border-border bg-sunken px-5 py-2.5 text-xs font-medium text-muted-foreground ${COLUMNS}`} aria-hidden>
        <span>{t('columnName')}</span>
        <span>{t('columnDetails')}</span>
        <span>{t('columnTags')}</span>
        <span className="text-right">{t('columnLast')}</span>
      </div>
      <ul className="divide-y divide-border">
        {rows.map((row) => {
          const last = row.lastAt ? <ShortTime value={row.lastAt} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground" /> : <span className="text-xs text-muted-foreground">{t('expired')}</span>;
          return (
            <li key={`${row.bot.id}-${row.peerId}`}>
              <Link
                href={`/adapter/${row.bot.platform}/${row.bot.id}?tab=chat&with=contact:${encodeURIComponent(row.peerId)}`}
                className={`flex flex-col gap-2 px-5 py-3.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pad:items-center ${COLUMNS}`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span className="relative shrink-0">
                    <PeerAvatar peer={{ ...row, type: 'contact', id: row.peerId }} />
                    <PlatformMark platform={row.bot.platform} dot className="absolute -bottom-0.5 -right-0.5 ring-2 ring-card" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{row.name}</span>
                    {manyBots ? <span className="block truncate text-xs text-muted-foreground">{row.bot.name}</span> : null}
                  </span>
                  <span className="shrink-0 pad:hidden">{last}</span>
                </span>
                {row.fields.length > 0 ? (
                  <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
                    {row.fields.map((x) => (
                      <span key={x.key} className="min-w-0 max-w-full truncate">
                        <span className="text-muted-foreground">{isKnown(x.key) ? field(x.key) : x.label || x.key.replace(/^custom:/, '')} </span>
                        <span className={x.key === 'phone' ? 'tabular-nums' : undefined}>{x.value}</span>
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="hidden pad:block" />
                )}
                {row.tags.length > 0 || row.note ? (
                  <span className="min-w-0 space-y-1">
                    {row.tags.length > 0 ? (
                      <span className="flex flex-wrap gap-1">
                        {row.tags.map((tag) => (
                          <Badge key={tag} variant="secondary">
                            {tag}
                          </Badge>
                        ))}
                      </span>
                    ) : null}
                    {row.note ? <span className="line-clamp-2 break-words text-xs text-muted-foreground">{row.note}</span> : null}
                  </span>
                ) : (
                  <span className="hidden pad:block" />
                )}
                <span className="hidden text-right pad:block">{last}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
