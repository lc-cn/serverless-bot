import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { ShortTime } from '@/components/ui/short-time';
import { Link } from '@/i18n/navigation';
import type { ChatThread } from '@/lib/chat/threads';
import { PeerAvatar } from './peer-avatar';
import { PlatformMark } from './platform-mark';
import { usePlatformText } from './platform-text';

export type ListedThread = { bot: { id: string; platform: string }; /** 是哪个机器人的，只有一个时不写 */ from?: { name: string } | { platform: string }; thread: ChatThread };

/** 首页的会话列表，几个机器人的排在一起 */
export function ThreadList({ items }: { items: ListedThread[] }) {
  const t = useTranslations('DashboardPage');
  const platformText = usePlatformText();
  const said = ({ last }: ChatThread) => (last.from === 'them' ? last.text : t(last.from === 'owner' ? 'byOwner' : 'byBot', { text: last.text }));
  return (
    <ul>
      {items.map(({ bot, from, thread }) => (
        <li key={`${bot.id}-${thread.type}-${thread.id}`}>
          <Link
            href={`/adapter/${bot.platform}/${bot.id}?tab=chat&with=${thread.type}:${encodeURIComponent(thread.id)}`}
            className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="relative shrink-0">
              <PeerAvatar peer={thread} />
              <PlatformMark platform={bot.platform} dot className="absolute -bottom-0.5 -right-0.5 ring-2 ring-card" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-baseline gap-2">
                {/* 放不下时先截机器人的名字，留住“末四位” */}
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="max-w-full shrink-0 truncate font-medium">{thread.name}</span>
                  {from ? <span className="min-w-0 truncate text-xs text-muted-foreground">{'name' in from ? from.name : platformText.name(bot.platform, from.platform)}</span> : null}
                </span>
                <ShortTime value={thread.last.at} className="shrink-0 text-xs tabular-nums text-muted-foreground" />
              </span>
              <span className="flex min-h-6 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{thread.waiting ? (thread.asked ?? thread.last.text) : said(thread)}</span>
                {thread.waiting ? <Badge variant={thread.waiting === 'failed' ? 'destructive' : 'warning'}>{t(`reason.${thread.waiting}`)}</Badge> : null}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
